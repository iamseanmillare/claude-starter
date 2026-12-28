#!/usr/bin/env node
/**
 * call-graph.js — who invokes whom across the ~/.claude operational system.
 *
 * The repo has a good CATALOG (INDEX.md, rinnegan/INDEX.md describe what each
 * script does) but had no MAP (who calls whom). That gap is not theoretical: on
 * 2026-08-17 `learner.js` was found to be invoked TWICE per session by two
 * different mechanisms — `rinnegan-session.sh` via shell (documented in
 * rinnegan/CLAUDE.md's SessionStart chain) and `digest.js` via require()
 * (documented nowhere). The undocumented caller was the one running ungated.
 *
 * Everything here is DERIVED from source on every run, so it cannot go stale the
 * way a hand-written diagram does. It only ever reports facts that are IN the
 * code; the reasoning ABOUT the code stays in qa/*.md where a human writes it.
 *
 * Three invocation mechanisms are parsed, because scanning only require() would
 * silently miss the entire SessionStart chain and produce a map that LOOKS
 * complete — the same false-green shape this audit exists to catch:
 *   require : js  -> js   (require('./x'))
 *   shell   : sh  -> js   (node "$DIR/x.js")
 *   hook    : settings.json event -> script
 *
 * Usage:
 *   node call-graph.js                    human-readable graph
 *   node call-graph.js --json             machine-readable
 *   node call-graph.js --who-calls <file> reverse lookup ("what breaks if I change this")
 *   node call-graph.js --calls <file>     forward lookup
 *   node call-graph.js --findings         audit findings only (used by audit-collect 1n)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(os.homedir(), '.claude');

// Scope is every script git knows about, tracked or new and not ignored, so a new folder is
// never a blind spot: a hand-kept folder list missed the status line, git-hooks/pre-commit and
// skills/voice-script/ in turn. A script is a .js/.sh/.mjs file, or an extensionless file whose
// first line is a node or sh/bash shebang (git-hooks/pre-commit).
const { execFileSync } = require('child_process');

function rel(p) {
  return p.split(path.sep).join('/').replace(ROOT.split(path.sep).join('/') + '/', '');
}

/** Every script in scope, keyed by repo-relative path, with its kind ('js' or 'sh'). */
function collectFiles() {
  const files = {};
  let list = [];
  try {
    list = execFileSync('git', ['-C', ROOT, 'ls-files', '--cached', '--others', '--exclude-standard'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n')
      .filter((f) => f && !f.startsWith('rinnegan/bench/cases/')); // saved test cases: made-up copies nothing runs
  } catch (e) { return files; }
  for (const r of list) {
    const base = r.split('/').pop();
    let kind = /\.(js|mjs)$/.test(base) ? 'js' : /\.sh$/.test(base) ? 'sh' : base.includes('.') ? null : 'shebang';
    if (!kind) continue;
    let src = '';
    try { src = fs.readFileSync(path.join(ROOT, r), 'utf8'); } catch (err) { continue; }
    if (kind === 'shebang') {
      const first = src.slice(0, 120).split('\n')[0];
      kind = /^#!.*\bnode\b/.test(first) ? 'js' : /^#!.*\b(ba)?sh\b/.test(first) ? 'sh' : null;
      if (!kind) continue;
    }
    // Generated data wearing a .js extension is not a participant in the call
    // graph — nothing invokes a data blob, so it reports as a false no-caller.
    // Detected by shape (a 2000+ char line in a large file), not by a filename
    // list that would go stale the next time a generated artifact is added.
    if (src.length > 20000 && src.split('\n').some(l => l.length > 2000)) continue;
    files[r] = { rel: r, dir: path.posix.dirname(r), base: base, kind: kind, src: src, isTest: /\.test\.js$/.test(base) };
  }
  return files;
}

/**
 * Resolve a path fragment seen in a shell command to a known file.
 * Shell calls use variables ($RINNEGAN_DIR), ~ expansion, and quotes, so match
 * on the trailing path segments rather than trying to expand the variable.
 * Returns { hit, ambiguous } — ambiguity is reported, never silently picked.
 */
function resolveFragment(fragment, files) {
  // Strip quotes and any trailing shell/JS punctuation the capture swept up
  // (a bare `)` on the end silently broke resolution on the first run).
  const clean = fragment.replace(/["']/g, '').replace(/[)\],;]+$/, '').trim();
  const base = clean.split('/').pop();
  if (!base || !/\.(js|sh|mjs)$/.test(base)) return { hit: null, ambiguous: [] };

  const byBase = Object.keys(files).filter(k => files[k].base === base);
  if (byBase.length === 1) return { hit: byBase[0], ambiguous: [] };
  if (byBase.length === 0) return { hit: null, ambiguous: [] };

  // Several files share this basename — disambiguate on the parent segment.
  const parent = clean.split('/').slice(-2, -1)[0];
  if (parent) {
    const narrowed = byBase.filter(k => k.split('/').slice(-2, -1)[0] === parent.replace(/^\$.*/, ''));
    if (narrowed.length === 1) return { hit: narrowed[0], ambiguous: [] };
  }
  return { hit: null, ambiguous: byBase };
}

/** Mechanism 1: require() between JS files. */
function requireEdges(files) {
  const edges = [];
  for (const k of Object.keys(files)) {
    const f = files[k];
    if (f.kind !== 'js') continue;
    const re = /require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(f.src)) !== null) {
      const spec = m[1];
      let target = path.posix.normalize(path.posix.join(path.posix.dirname(k), spec));
      const candidates = [target, target + '.js', target + '/index.js', target + '.mjs'];
      const hit = candidates.find(c => files[c]);
      // Skip self-requires: several scripts re-require themselves to reach a
      // named export from their own CLI block. That is not a caller.
      if (hit && hit !== k) edges.push({ from: k, to: hit, via: 'require' });
    }
  }
  return edges;
}

/** Mechanism 2: shell scripts spawning node scripts. */
function shellEdges(files) {
  const edges = [];
  const unresolved = [];
  for (const k of Object.keys(files)) {
    const f = files[k];
    if (f.kind !== 'sh') continue;
    const lines = f.src.split(/\r?\n/);
    // A script path held in a variable (`SMOKE=".../smoke.js"`, then `node "$SMOKE"`) is the
    // same call as a literal one. Unresolved, session-notify.sh's critical preflight, the one
    // caller that runs smoke.js at every session start, read as no caller at all.
    const shVars = {};
    for (const line of lines) {
      const am = /^\s*(?:export\s+|local\s+|readonly\s+)?([A-Za-z_]\w*)=(["']?)([^"'\s;]+\.(?:js|sh|mjs))\2\s*(?:#.*)?$/.exec(line);
      if (am) shVars[am[1]] = am[3];
      // A path built from the script's own folder (`qa_js="$(dirname "${BASH_SOURCE[0]}")/qa-checks.js"`)
      // resolves on its trailing filename, as resolveFragment does for any path.
      const dm = !am && /^\s*(?:export\s+|local\s+|readonly\s+)?([A-Za-z_]\w*)=.*\/([^"'\s;\/]+\.(?:js|sh|mjs))["']?\s*(?:#.*)?$/.exec(line);
      if (dm) shVars[dm[1]] = dm[2];
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*#/.test(line)) continue;
      const re = /\bnode\s+((?:"[^"]+")|(?:'[^']+')|(?:[^\s;|&]+))/g;
      let m;
      while ((m = re.exec(line)) !== null) {
        let frag = m[1];
        if (/^-/.test(frag.replace(/["']/g, ''))) continue; // node -e / node --flag
        const vref = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(frag.replace(/["']/g, ''));
        if (vref && shVars[vref[1]]) frag = shVars[vref[1]];
        const { hit, ambiguous } = resolveFragment(frag, files);
        if (hit) edges.push({ from: k, to: hit, via: 'shell', line: i + 1 });
        else if (/\.(js|mjs)/.test(frag)) unresolved.push({ from: k, line: i + 1, fragment: frag.replace(/["']/g, ''), ambiguous: ambiguous });
      }
    }
  }
  return { edges, unresolved };
}

/**
 * Mechanism 3: JS spawning another script via child_process.
 *
 * Missed on the first run, which then reported `audit-collect.js` and
 * `qa-update.js` as having NO caller — both are in fact invoked by the commit-time
 * check (`git-hooks/qa-checks.js`) through `execFileSync('node', [script, ...])`. The path is assembled with path.join,
 * so there is no literal path to match; the resolvable part is the trailing
 * filename string. Restricting this to files that actually require child_process
 * keeps unrelated filename mentions out of the graph.
 */
function spawnEdges(files) {
  const edges = [];
  for (const k of Object.keys(files)) {
    const f = files[k];
    if (f.kind !== 'js') continue;
    if (!/child_process/.test(f.src)) continue;

    // Locals that hold a script path: `const script = path.join(..., 'x.js')`. Kept as a list
    // with positions, because one name is often reassigned per block (smoke.js assigns
    // `guardPath` to guard.js, guard-files.js and guard-web.js in turn), and a call site
    // means the assignment nearest above it, not whichever came last in the file.
    const varDefs = [];
    const vre = /(?:const|let|var)\s+(\w+)\s*=\s*[^;\n]*?['"]([\w.-]+\.(?:js|sh|mjs))['"]/g;
    let vm;
    while ((vm = vre.exec(f.src)) !== null) varDefs.push({ name: vm[1], file: vm[2], at: vm.index });
    const varNames = [...new Set(varDefs.map(d => d.name))];

    // Local wrappers are call sites too. smoke.js and collect.js never call execSync at the
    // spawn site; they call `run(...)`, which does, so scanning only the child_process names
    // missed every script smoke.js exercises and collect.js -> smoke.js. A top-level function
    // joins the set when its body calls a name already in it, repeated until nothing new
    // joins, so a wrapper of a wrapper (runWithStdin -> run) is found as well.
    const callNames = new Set(['execFileSync', 'execSync', 'spawnSync', 'spawn', 'execFile', 'fork', 'exec']);
    const fns = [];
    const fre = /^function\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/gm;
    let fm;
    while ((fm = fre.exec(f.src)) !== null) fns.push({ name: fm[1], body: fm[2] });
    let grew = true;
    while (grew) {
      grew = false;
      for (const fn of fns) {
        if (callNames.has(fn.name)) continue;
        if ([...callNames].some(n => new RegExp('\\b' + n + '\\s*\\(').test(fn.body))) { callNames.add(fn.name); grew = true; }
      }
    }

    // Only attribute an edge at an actual spawn CALL SITE. Scanning the whole
    // file for any `*.js` literal over-detects wildly: guard-files.js lists every
    // other guard in SELF_MOD as a *protected path*, and a whole-file scan read
    // those as spawns, turning 5 real multi-mechanism findings into 25.
    const cre = new RegExp('\\b(?:' + [...callNames].join('|') + ')\\s*\\(([\\s\\S]{0,300}?)\\)', 'g');
    const seen = new Set();
    let cm;
    while ((cm = cre.exec(f.src)) !== null) {
      const chunk = cm[1];
      const cands = [];
      let lm;
      const lre = /['"]([\w.-]+\.(?:js|sh|mjs))['"]/g;
      while ((lm = lre.exec(chunk)) !== null) cands.push(lm[1]);
      for (const v of varNames) {
        if (!new RegExp('\\b' + v + '\\b').test(chunk)) continue;
        const before = varDefs.filter(d => d.name === v && d.at < cm.index);
        const def = before.length ? before[before.length - 1] : varDefs.find(d => d.name === v);
        cands.push(def.file);
      }
      for (const c of cands) {
        const { hit } = resolveFragment(c, files);
        if (hit && hit !== k && !seen.has(hit)) { seen.add(hit); edges.push({ from: k, to: hit, via: 'spawn' }); }
      }
    }
  }
  return edges;
}

/**
 * Mechanism 4: invoked from prose. Skills are markdown, so a script a SKILL.md
 * tells the model to run has a real caller that no code scanner can see. Without
 * this, every skill script (`qa-update.js`, `lookup.js`)
 * reads as orphaned, and 27 false orphans would bury the 5 findings that matter.
 *
 * An INVOCATION, not a mention. The first cut matched any `[\w.-]+\.js` token in a
 * doc, so describing a script counted as calling it — and since retiring a script
 * leaves its INDEX.md line behind, every dead script kept a caller forever. That is
 * how `rinnegan/build-graph-data.js` (the only refresher for graph.html, invoked by
 * nothing) reported clean for months: `--who-calls` showed `rinnegan/INDEX.md [doc]`.
 * Requiring a `node` / `bash` / `sh` prefix is the whole difference
 * between "a doc tells you to run this" and "a doc mentions this exists". Tightened
 * 2026-08-29; `doc` edges are still excluded from execEdgeIds, so the baseline is
 * untouched by the change.
 */
function docEdges(files) {
  const edges = [];
  const docs = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    let entries;
    try { entries = fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (/^(cache|projects|node_modules|digests|logs|backups|\.git)$/.test(e.name)) continue;
        walk(d + '/' + e.name, depth + 1);
      } else if (/\.md$/.test(e.name)) docs.push(d + '/' + e.name);
    }
  };
  // Instruction surfaces only. `qa/` is DESCRIPTIVE — specs about the system — and never
  // tells you to run something as part of a workflow, so a command appearing there is a
  // quotation, not a call. Including it inverted the check twice in one session: the
  // qa/rinnegan/data.md limitation written to record that NOBODY runs build-graph-data.js quotes
  // its own fallback string ("No data loaded. Run: node build-graph-data.js") and that
  // quotation marked the script reachable. qa/ is still scanned by 1o and 1p, just not
  // treated as a caller.
  for (const d of ['skills', 'rinnegan']) walk(d, 0);
  for (const f of ['CLAUDE.md', 'INDEX.md', 'README.md']) {
    if (fs.existsSync(path.join(ROOT, f))) docs.push(f);
  }

  for (const doc of docs) {
    let src = '';
    try { src = fs.readFileSync(path.join(ROOT, doc), 'utf8'); } catch (e) { continue; }
    const seen = new Set();
    const add = (frag) => {
      const { hit } = resolveFragment(frag, files);
      if (hit && !seen.has(hit)) { seen.add(hit); edges.push({ from: doc, to: hit, via: 'doc' }); }
    };

    const re = /\b(?:node|bash|sh)\s+["']?([^\s"';|&`]+\.(?:js|sh|mjs))/g;
    let m;
    while ((m = re.exec(src)) !== null) add(m[1]);

    // Second shape: a command TABLE ROW writes the bare command in a code span —
    // `| Merge two entries | `merge.js <source> <target>` |`. rinnegan/INDEX.md's
    // "If you need..." table is entirely this form and is as much an instruction to run
    // the script as a node-prefixed line.
    //
    // Scoped to table rows, not to any code span, and that scoping is load-bearing.
    // The looser version marked a script reachable the moment prose quoted its command
    // form — including the qa/rinnegan/data.md Known Limitation that exists to say
    // `build-graph-data.js --inline` is what NOBODY runs. Writing down that a script is
    // dead must not be what makes it look alive. Same defect class as 1o's retirement
    // notes: in a repo that documents its own decay, prose about a script keeps
    // resembling a call to it, so every doc-derived edge needs a shape a sentence
    // cannot accidentally have.
    for (const line of src.split(/\r?\n/)) {
      if (!/^\s*\|/.test(line)) continue;
      const spanRe = /`([^`\n]+)`/g;
      let sm;
      while ((sm = spanRe.exec(line)) !== null) {
        const parts = sm[1].trim().split(/\s+/);
        if (/\.(js|sh|mjs)$/.test(parts[0])) add(parts[0]);
      }
    }
  }
  return edges;
}

/**
 * Mechanism 6: shell aliases and functions in home/.
 *
 * `alias journal='node ~/.claude/rinnegan/journal-analytics.js'` is a real caller
 * living outside every scanned directory, and qa/rinnegan/data.md (Known Limitations, the stats.js line) records the cost of
 * missing it: journal-analytics.js "looks identical by a naive scan but is **live** via
 * `alias journal` at `home/bashrc:16` — check `home/` before calling any script dead".
 * That warning existed because a human had to catch it by hand. Scanning home/ makes
 * the no-caller check unable to repeat the mistake. Added 2026-08-29.
 */
function aliasEdges(files) {
  const edges = [];
  const dir = path.join(ROOT, 'home');
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return edges; }
  for (const e of entries) {
    if (!e.isFile()) continue;
    let src = '';
    try { src = fs.readFileSync(path.join(dir, e.name), 'utf8'); } catch (err) { continue; }
    const re = /\b(?:node|bash|sh)\s+["']?([^\s"';|&]+\.(?:js|sh|mjs))/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const { hit } = resolveFragment(m[1], files);
      if (hit) edges.push({ from: 'home/' + e.name, to: hit, via: 'alias' });
    }
  }
  return edges;
}

/** Mechanism 5: settings.json hook registrations. */
function hookEdges(files) {
  const edges = [];
  const unresolved = [];
  let settings;
  try { settings = JSON.parse(fs.readFileSync(path.join(ROOT, 'settings.json'), 'utf8')); }
  catch (e) { return { edges, unresolved, error: 'settings.json unreadable' }; }

  const hooks = settings.hooks || {};
  for (const event of Object.keys(hooks)) {
    for (const group of hooks[event] || []) {
      for (const h of group.hooks || []) {
        const cmd = h.command || '';
        const re = /([^\s"';|&]+\.(?:js|sh|mjs))/g;
        let m;
        let matched = false;
        while ((m = re.exec(cmd)) !== null) {
          const { hit, ambiguous } = resolveFragment(m[1], files);
          if (hit) { edges.push({ from: 'settings.json:' + event, to: hit, via: 'hook', event: event }); matched = true; }
          else unresolved.push({ from: 'settings.json:' + event, fragment: m[1], ambiguous: ambiguous });
        }
        if (!matched && !/\.(js|sh|mjs)/.test(cmd)) {
          // inline command with no script file — recorded so the count stays honest
          edges.push({ from: 'settings.json:' + event, to: '(inline command)', via: 'hook', event: event });
        }
      }
    }
  }
  // The status line is a settings.json command too, run on every redraw.
  const sl = (settings.statusLine && settings.statusLine.command) || '';
  const slRe = /([^\s"';|&]+\.(?:js|sh|mjs))/g;
  let sm;
  while ((sm = slRe.exec(sl)) !== null) {
    const { hit, ambiguous } = resolveFragment(sm[1], files);
    if (hit) edges.push({ from: 'settings.json:statusLine', to: hit, via: 'hook', event: 'statusLine' });
    else unresolved.push({ from: 'settings.json:statusLine', fragment: sm[1], ambiguous: ambiguous });
  }
  return { edges, unresolved };
}

function buildGraph() {
  const files = collectFiles();
  const reqE = requireEdges(files);
  const spE = spawnEdges(files);
  const docE = docEdges(files);
  const alE = aliasEdges(files);
  const sh = shellEdges(files);
  const hk = hookEdges(files);
  // Dedupe: a caller that requires the same target twice (digest.js pulls
  // tag-digest for the tagger and again for shouldTag) is one dependency, not two.
  const rawEdges = [].concat(reqE, spE, sh.edges, hk.edges, alE, docE);
  const seenEdge = new Set();
  const edges = rawEdges.filter(e => {
    const id = e.from + '>' + e.to + '>' + e.via;
    if (seenEdge.has(id)) return false;
    seenEdge.add(id);
    return true;
  });

  const callers = {};   // file -> [{from, via}]
  const callees = {};   // file -> [{to, via}]
  for (const e of edges) {
    if (e.to !== '(inline command)') {
      (callers[e.to] = callers[e.to] || []).push({ from: e.from, via: e.via, line: e.line });
    }
    (callees[e.from] = callees[e.from] || []).push({ to: e.to, via: e.via, line: e.line });
  }

  return {
    files,
    edges,
    callers,
    callees,
    unresolved: [].concat(sh.unresolved, hk.unresolved),
    counts: {
      files: Object.keys(files).length,
      require: edges.filter(e => e.via === 'require').length,
      spawn: edges.filter(e => e.via === 'spawn').length,
      shell: edges.filter(e => e.via === 'shell').length,
      hook: edges.filter(e => e.via === 'hook').length,
      alias: edges.filter(e => e.via === 'alias').length,
      doc: edges.filter(e => e.via === 'doc').length,
      total: edges.length
    }
  };
}

/**
 * Findings, in the shape audit-collect consumes.
 *
 * `multiMechanism` is the finding this tool was built for: a script reached both
 * by a shell call and by a require() has two independent entry points, and the
 * second one is routinely the undocumented one (learner.js). It is reported as a
 * fact to verify, not as a defect — two entry points can be correct.
 */
const BASELINE = path.join(ROOT, 'scripts', 'audit', 'call-graph-baseline.json');

function loadBaseline() {
  try { return JSON.parse(fs.readFileSync(BASELINE, 'utf8')); }
  catch (e) { return null; }
}

/** Stable id for a finding, so the baseline survives reordering. */
function findingId(f) {
  return f.type + '|' + f.file + '|' + (f.fragment || '') + '|' + ((f.mechanisms || []).slice().sort().join(','));
}

/**
 * Write the current findings as the accepted baseline. Tracked in git on
 * purpose: a new edge then shows up as a line in the commit diff, which is the
 * cheapest possible review of "something now calls something else".
 */
function writeBaseline() {
  const { callGraphFindings } = collectCallGraph({ raw: true });
  // `no-caller` is never baselined. multi-mechanism is a FACT to confirm once, so
  // accepting it is right; no-caller is a QUESTION ("is this dead?") and accepting it
  // answers the question by silencing it. A blanket --baseline run swept
  // build-graph-data.js and link.js into `accepted` on 2026-08-29, one command after
  // the audit surfaced them, which is the exact outcome the check exists to prevent.
  // A deliberate exception goes in KNOWN_ORPHANS with its reason attached, the same
  // way audit-collect 1o carries its accepted orphans.
  const baselineable = callGraphFindings.filter(f => f.type !== 'no-caller');
  const data = {
    _meta: {
      description: 'Accepted call-graph findings AND execution edges. Regenerate with: node call-graph.js --baseline',
      updated: new Date().toISOString().slice(0, 10),
      count: baselineable.length,
      note: 'no-caller findings are excluded by design — see writeBaseline()'
    },
    accepted: baselineable.map(findingId).sort(),
    acceptedEdges: execEdgeIds(buildGraph())
  };
  fs.writeFileSync(BASELINE, JSON.stringify(data, null, 2) + '\n');
  return data;
}

/**
 * Execution edges only, as stable ids.
 *
 * Tracking findings alone was not enough, and a red-green test is what proved it:
 * injecting a real new `require('./learner')` into stats.js produced NO finding,
 * because learner.js was already flagged multi-mechanism and its mechanism set
 * did not change. The edge is the thing that appears when someone wires two
 * scripts together, so the edge is what has to be watched. `doc` edges are
 * excluded — 320 of them, and a markdown mention is not a wiring change.
 */
function execEdgeIds(g) {
  const EXEC = new Set(['require', 'spawn', 'shell', 'hook', 'alias']);
  return [...new Set(g.edges.filter(e => EXEC.has(e.via)).map(e => e.from + ' -> ' + e.to + ' [' + e.via + ']'))].sort();
}

/**
 * @param {{raw?: boolean}} opts raw:true returns every finding; default returns
 * only findings NOT in the baseline. Without this the check reports the same 12
 * known multi-mechanism entries on every run, and a warning that fires every
 * time is a warning nobody reads — the failure mode this audit exists to prevent.
 */
function collectCallGraph(opts) {
  const raw = opts && opts.raw;
  const g = buildGraph();
  const findings = [];

  // Only EXECUTION mechanisms count here. A `doc` edge means a markdown file
  // names the script, which is how skills invoke things — it is not a second
  // runtime entry point, and counting it would flag nearly every file.
  const EXEC = new Set(['require', 'spawn', 'shell', 'hook', 'alias']);
  for (const target of Object.keys(g.callers)) {
    const vias = new Set(g.callers[target].filter(c => EXEC.has(c.via)).map(c => c.via));
    if (vias.size > 1) {
      findings.push({
        type: 'multi-mechanism',
        file: target,
        mechanisms: [...vias],
        callers: g.callers[target].filter(c => EXEC.has(c.via)).map(c => c.from + ' (' + c.via + ')'),
        note: 'invoked by more than one mechanism — confirm every caller is documented and gated'
      });
    }
  }

  // git-hooks/ is run by git through core.hooksPath, backup/ by a systemd timer, mailbrief/ and
  // rinnegan/bench/ by hand, home/windows/ on the laptop, mods/*/skills/ by the third-party skill
  // it ships with: edges no scan of this tree can see.
  const entryish = /^(hooks\/|git-hooks\/|scripts\/|backup\/|mailbrief\/|rinnegan\/bench\/|home\/windows\/|mods\/[^/]+\/skills\/)|(-session\.sh|-prompt\.sh|-notify\.sh)$/;
  // Same accepted-orphan list audit-collect 1o carries, so one exception is never
  // reported from two modules.
  const KNOWN_ORPHANS = new Set([]);
  for (const k of Object.keys(g.files)) {
    const f = g.files[k];
    if (f.isTest) continue;
    // A `doc` caller still counts here, deliberately: a CLI tool the docs tell you to
    // run is reached, just not by code. What changed 2026-08-29 is what earns a doc
    // edge — an invocation, not a mention (see docEdges). Before that tightening this
    // line exempted every script any markdown file named, dead ones included.
    if (g.callers[k]) continue;
    if (entryish.test(k)) continue;
    if (KNOWN_ORPHANS.has(k)) continue;
    if (/\/(SKILL|index)\.js$/.test(k)) continue;
    findings.push({
      type: 'no-caller',
      file: k,
      note: 'no require/spawn/shell/hook edge reaches this — CLI-only entrypoint, or dead. A doc naming it does not count as a caller'
    });
  }

  for (const u of g.unresolved) {
    findings.push({
      type: 'unresolved-invocation',
      file: u.from,
      fragment: u.fragment,
      ambiguous: u.ambiguous,
      note: u.ambiguous && u.ambiguous.length
        ? 'basename matches several files — cannot attribute the edge'
        : 'script invoked but no matching file found — stale path or external tool'
    });
  }

  if (raw) return { counts: g.counts, callGraphFindings: findings };

  const base = loadBaseline();
  if (!base) {
    return {
      counts: g.counts,
      callGraphFindings: findings,
      baseline: 'missing — run `node call-graph.js --baseline` to accept the current graph'
    };
  }
  const accepted = new Set(base.accepted || []);
  const isNew = findings.filter(f => !accepted.has(findingId(f)));
  const currentIds = new Set(findings.map(findingId));
  const resolved = (base.accepted || []).filter(id => !currentIds.has(id));

  // New wiring: an execution edge that was not in the baseline. This is the
  // primary signal — `digest.js -> learner.js [require]` would have appeared here
  // the day it was added, instead of being found by accident months later.
  const acceptedEdges = new Set(base.acceptedEdges || []);
  const nowEdges = execEdgeIds(g);
  for (const id of nowEdges) {
    if (!acceptedEdges.has(id)) {
      isNew.push({
        type: 'new-edge',
        file: id.split(' -> ')[1].replace(/ \[.*$/, ''),
        edge: id,
        note: 'new invocation not in the baseline — confirm it is documented and gated, then rerun --baseline'
      });
    }
  }
  const removedEdges = (base.acceptedEdges || []).filter(id => !nowEdges.includes(id));

  return {
    counts: g.counts,
    callGraphFindings: isNew,
    baselineAccepted: accepted.size,
    baselineEdges: acceptedEdges.size,
    // Disappearances are not issues, but they mean the baseline is stale and
    // should be regenerated — surfaced, never counted as a problem.
    resolvedSinceBaseline: resolved,
    removedEdges: removedEdges
  };
}

// ---------------- CLI ----------------
if (require.main === module) {
  const args = process.argv.slice(2);
  const g = buildGraph();

  const whoIdx = args.indexOf('--who-calls');
  const callsIdx = args.indexOf('--calls');

  if (args.includes('--baseline')) {
    const d = writeBaseline();
    console.log('baseline written: ' + d._meta.count + ' findings accepted -> ' + rel(BASELINE));
    process.exit(0);
  }

  if (args.includes('--json')) {
    console.log(JSON.stringify({ counts: g.counts, callers: g.callers, callees: g.callees, unresolved: g.unresolved }, null, 2));
  } else if (args.includes('--findings')) {
    console.log(JSON.stringify(collectCallGraph(), null, 2));
  } else if (whoIdx !== -1 && args[whoIdx + 1]) {
    const q = args[whoIdx + 1];
    const keys = Object.keys(g.files).filter(k => k === q || g.files[k].base === q || k.endsWith('/' + q));
    if (!keys.length) { console.log('no such file in scope:', q); process.exit(1); }
    for (const k of keys) {
      console.log(k);
      const cs = g.callers[k] || [];
      if (!cs.length) console.log('   (no caller found — CLI-only entrypoint, or dead)');
      for (const c of cs) console.log('   <- ' + c.from + '  [' + c.via + (c.line ? ':' + c.line : '') + ']');
    }
  } else if (callsIdx !== -1 && args[callsIdx + 1]) {
    const q = args[callsIdx + 1];
    const keys = Object.keys(g.files).filter(k => k === q || g.files[k].base === q || k.endsWith('/' + q));
    if (!keys.length) { console.log('no such file in scope:', q); process.exit(1); }
    for (const k of keys) {
      console.log(k);
      for (const c of (g.callees[k] || [])) console.log('   -> ' + c.to + '  [' + c.via + (c.line ? ':' + c.line : '') + ']');
    }
  } else {
    console.log('files in scope: ' + g.counts.files);
    console.log('edges: ' + g.counts.total + '  (require ' + g.counts.require + ', spawn ' + g.counts.spawn +
      ', shell ' + g.counts.shell + ', hook ' + g.counts.hook + ', doc ' + g.counts.doc + ')\n');
    const targets = Object.keys(g.callers).sort((a, b) => g.callers[b].length - g.callers[a].length);
    console.log('most-invoked files:');
    for (const t of targets.slice(0, 12)) {
      const vias = [...new Set(g.callers[t].map(c => c.via))].join('+');
      console.log('  ' + String(g.callers[t].length).padStart(2) + '  ' + t.padEnd(38) + ' [' + vias + ']');
    }
    const all = collectCallGraph({ raw: true }).callGraphFindings;
    const res = collectCallGraph();
    console.log('\nfindings: ' + all.length + ' total, ' + res.callGraphFindings.length + ' new since baseline' +
      (res.baseline ? '  (' + res.baseline + ')' : ''));
    for (const x of all) {
      const isNew = res.callGraphFindings.some(n => findingId(n) === findingId(x));
      console.log('  ' + (isNew ? 'NEW ' : '    ') + '[' + x.type + '] ' + x.file + (x.fragment ? '  ' + x.fragment : ''));
    }
    if (res.resolvedSinceBaseline && res.resolvedSinceBaseline.length) {
      console.log('\nresolved since baseline (rerun --baseline to accept): ' + res.resolvedSinceBaseline.length);
    }
  }
}

module.exports = { buildGraph, collectCallGraph, writeBaseline, findingId };

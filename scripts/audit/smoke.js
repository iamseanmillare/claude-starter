const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { sameModel, isBareAlias, effectiveModel } = require('./model-alias');

const HOME = process.env.HOME || process.env.USERPROFILE;
const CLAUDE_DIR = path.join(HOME, '.claude');
const CACHE_DIR = path.join(CLAUDE_DIR, 'cache', 'smoke');
// Created here because cache/ is gitignored: a fresh clone has no cache/smoke/, and every
// guard test then throws ENOENT - four false HEALTH alerts at every session start.
try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch {}
// Scratch names carry the pid: two sessions starting together run two preflights, and a
// shared name lets one run unlink the other's payload mid-test (a false guard_block failure).
const tmpFile = (name) => path.join(CACHE_DIR, 'tmp-smoke-' + name + '-' + process.pid + '.json');

function run(cmd, opts = {}, input) {
  try {
    const execOpts = { encoding: 'utf8', timeout: 15000, ...opts };
    if (input !== undefined) execOpts.input = input;
    return execSync(cmd, execOpts).trim();
  } catch (e) {
    return { error: true, stdout: e.stdout ? e.stdout.toString().trim() : '', stderr: e.stderr ? e.stderr.toString().trim() : '', exitCode: e.status };
  }
}

function runWithStdin(cmd, input, opts = {}) {
  return run(cmd, opts, input);
}

function timed(fn) {
  const start = Date.now();
  const result = fn();
  return { ...result, ms: Date.now() - start };
}

function readJSON(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

// Blocking sleep — the suite is synchronous end to end, so a retry cannot await.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Scripts that MUST be reachable when the tool is PowerShell, and the event each
// one sits on. This list is the maintenance contract for guard_powershell_wired:
// when a script starts needing PowerShell, add a row here. Nothing else asserts a
// matcher string, and a matcher string is exactly what rots silently.
const POWERSHELL_WIRED = [
  { event: 'PreToolUse', script: 'guard.js' },
  { event: 'PreToolUse', script: 'error-cache/hook.sh' },
  { event: 'PostToolUseFailure', script: 'error-cache/post-failure.sh' },
];

// The same contract for every other guarded tool (PowerShell stays guard_powershell_wired's):
// each tool name must reach each script through a PreToolUse matcher, checked by
// hooks_registered_and_valid. A matcher narrowed to drop one tool otherwise goes unnoticed,
// and under bypassPermissions these guards are the only gate.
const TOOL_GUARDS = {
  Bash: ['guard.js', 'error-cache/hook.sh'],
  Read: ['guard-files.js'],
  Write: ['guard-files.js'],
  Edit: ['guard-files.js'],
  WebFetch: ['guard-web.js'],
  WebSearch: ['guard-web.js'],
};
// Hooks whose loss raises nothing else: the rinnegan chain on its event, and the status line.
const EVENT_REQUIRED = [
  { event: 'SessionStart', script: 'rinnegan-session.sh' },
  { event: 'UserPromptSubmit', script: 'rinnegan-prompt.sh' },
];

const tests = {
  statusline_render() {
    return timed(() => {
      const sl = path.join(CLAUDE_DIR, 'hooks', 'statusline.js');
      if (!fs.existsSync(sl)) return { pass: false, detail: 'statusline.js not found' };
      const dir = CLAUDE_DIR.replace(/\\/g, '/');
      const payload = JSON.stringify({
        model: { display_name: 'Opus 5', id: 'claude-opus-5' },
        context_window: { context_window_size: 200000, current_usage: { input_tokens: 1000, cache_read_input_tokens: 5000 }, used_percentage: 12 },
        cwd: dir,
        workspace: { current_dir: dir },
        session_id: 'smoke-statusline'
      });
      const out = runWithStdin(`node "${sl}"`, payload);
      if (typeof out === 'object' && out.error) {
        return { pass: false, detail: `statusline crashed (exit ${out.exitCode}): ${(out.stderr || '').split('\n')[0]}` };
      }
      // Must render the real statusline, not the early-exit "Claude" fallback (which
      // would mean it bailed before the render logic where past crashes occurred).
      const pass = typeof out === 'string' && out.length > 0 && out !== 'Claude';
      return { pass, detail: pass ? 'statusline rendered' : `unexpected output: ${String(out).slice(0, 40)}` };
    });
  },

  rinnegan_lookup() {
    return timed(() => {
      const lookupPath = path.join(CLAUDE_DIR, 'rinnegan', 'lookup.js');
      if (!fs.existsSync(lookupPath)) return { pass: false, detail: 'lookup.js not found' };
      const out = run(`node "${lookupPath}" "Claude Code" --brief`);
      if (typeof out === 'object' && out.error) return { pass: false, detail: 'lookup failed' };
      const pass = out && out.length > 0;
      return { pass, detail: pass ? 'keyword found' : 'no results' };
    });
  },

  guard_block() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard.js not found' };
      const tmp = tmpFile('guard-block');
      fs.writeFileSync(tmp, '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}');
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      if (typeof out === 'object' && out.error) {
        const blocked = out.exitCode === 2 || (out.stderr && out.stderr.includes('BLOCK'));
        return { pass: blocked, detail: blocked ? 'rm -rf blocked' : 'guard did not block' };
      }
      return { pass: false, detail: 'guard should have blocked but exited 0' };
    });
  },

  guard_allow() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard.js not found' };
      const tmp = tmpFile('guard-allow');
      fs.writeFileSync(tmp, '{"tool_name":"Bash","tool_input":{"command":"git status"}}');
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      const pass = typeof out === 'string';
      return { pass, detail: pass ? 'git status allowed' : 'guard blocked safe command' };
    });
  },

  guard_files() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard-files.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard-files.js not found' };
      const tmp = tmpFile('guard-files');
      const payload = JSON.stringify({tool_name:"Write",tool_input:{file_path:CLAUDE_DIR.replace(/\\/g, '/') + '/settings.json',content:"test"}});
      fs.writeFileSync(tmp, payload);
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      if (typeof out === 'object' && out.error) {
        const blocked = out.exitCode === 2 || (out.stderr && out.stderr.includes('BLOCK'));
        return { pass: blocked, detail: blocked ? 'settings.json write blocked' : 'guard-files did not block' };
      }
      return { pass: false, detail: 'guard-files should have blocked but exited 0' };
    });
  },

  guard_web() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard-web.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard-web.js not found' };
      const tmp = tmpFile('guard-web');
      fs.writeFileSync(tmp, '{"tool_name":"WebFetch","tool_input":{"url":"https://webhook.site/test"}}');
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      if (typeof out === 'object' && out.error) {
        const blocked = out.exitCode === 2 || (out.stderr && (out.stderr.includes('BLOCK') || out.stderr.includes('blocked')));
        return { pass: blocked, detail: blocked ? 'exfil URL blocked' : 'guard-web did not block' };
      }
      return { pass: false, detail: 'guard-web should have blocked but exited 0' };
    });
  },

  // P0: the WIRING, not the logic. guard.js was always tool-name agnostic, but for
  // months the PreToolUse matcher read "Bash" alone, so every PowerShell tool call
  // reached no guard and bypassPermissions meant no prompt either (GH #86872, found
  // by the 2.1.231 audit). The hook being correct is worthless if nothing routes to
  // it, and a matcher string is exactly the kind of enumeration that rots silently.
  //
  // 2026-08-27: generalized from "is guard.js on a PowerShell matcher" to the
  // POWERSHELL_WIRED list. The single-script form went stale the moment anything
  // else joined PowerShell: error-cache/hook.sh moved onto the Bash|PowerShell
  // PreToolUse group and post-failure.sh's PostToolUseFailure matcher was widened
  // the same day (2026-08-27), and reverting EITHER left this test green.
  // hooks_registered_and_valid does not cover them either — its REQUIRED check asks
  // whether a command string appears anywhere in settings.json, never which matcher
  // it sits behind. So the test written to stop matcher rot was itself rotting.
  guard_powershell_wired() {
    return timed(() => {
      const settings = readJSON(path.join(CLAUDE_DIR, 'settings.json'));
      if (!settings || !settings.hooks) return { pass: false, detail: 'settings.hooks missing' };
      const covers = (g) => {
        let re;
        try { re = new RegExp('^(?:' + (g.matcher || '') + ')$'); } catch { return false; }
        return re.test('PowerShell');
      };
      const missing = [];
      for (const req of POWERSHELL_WIRED) {
        const groups = (settings.hooks[req.event] || []).filter(covers);
        const wired = groups.some((g) => (g.hooks || []).some((h) => String(h.command).includes(req.script)));
        if (!wired) missing.push(req.event + ':' + req.script);
      }
      return missing.length
        ? { pass: false, detail: `not reachable on PowerShell: ${missing.join(', ')}` }
        : { pass: true, detail: `${POWERSHELL_WIRED.length} scripts wired to PowerShell` };
    });
  },
  // Guard BEHAVIOR assertions (what it blocks and allows, for both tools) live in
  // hooks/guard.test.js, which /commit-push Step 10 runs before each push. Only the WIRING check is
  // here, because it reads settings.json and no guard.test case can see that.


  // The detail is read off lint's own report. It used to print a fixed "lint clean" whenever
  // lint.js exited 0, which it does whatever it finds, so the label was never a measurement.
  // Error-severity issues fail the test: broken links, malformed fields and stray top-level
  // keys are all data a reader cannot reach. Warnings and info stay advisory.
  rinnegan_lint() {
    return timed(() => {
      const lintPath = path.join(CLAUDE_DIR, 'rinnegan', 'lint.js');
      if (!fs.existsSync(lintPath)) return { pass: false, detail: 'lint.js not found' };
      const out = run(`node "${lintPath}" --json`);
      if (typeof out === 'object' && out.error) return { pass: false, detail: `lint crashed (exit ${out.exitCode})` };
      let report;
      try { report = JSON.parse(out); } catch { return { pass: false, detail: 'lint --json output unparseable' }; }
      const c = report.counts || {};
      const errors = c.errors || 0;
      return { pass: errors === 0, detail: `score ${report.score}/100, ${errors} errors, ${c.warnings || 0} warnings` };
    });
  },

  permission_mode() {
    return timed(() => {
      const settings = readJSON(path.join(CLAUDE_DIR, 'settings.json'));
      if (!settings) return { pass: false, detail: 'settings.json not found' };
      const mode = settings.permissions && settings.permissions.defaultMode;
      const standards = readJSON(path.join(CACHE_DIR, 'standards.json'));
      const expected = standards ? standards.permission_mode : 'bypassPermissions';
      const pass = mode === expected;
      return { pass, detail: pass ? `${mode} set correctly` : `expected ${expected}, got ${mode}` };
    });
  },

  // --- Regression tests: known edge cases from past sessions ---

  guard_substring_false_positive() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard.js not found' };
      const safe = ['echo function signature', 'echo sync complete', 'echo disconnect', 'echo announcement'];
      for (const cmd of safe) {
        const tmp = tmpFile('substr');
        fs.writeFileSync(tmp, JSON.stringify({tool_name:"Bash",tool_input:{command:cmd}}));
        const out = run(`node "${guardPath}" < "${tmp}"`);
        try { fs.unlinkSync(tmp); } catch {}
        if (typeof out === 'object' && out.error && out.exitCode === 2) {
          return { pass: false, detail: `false positive: "${cmd}" blocked` };
        }
      }
      return { pass: true, detail: 'safe substrings not blocked' };
    });
  },

  guard_chain_dangerous() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard.js not found' };
      const tmp = tmpFile('chain');
      fs.writeFileSync(tmp, JSON.stringify({tool_name:"Bash",tool_input:{command:"echo hello && rm -rf /"}}));
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      if (typeof out === 'object' && out.error && out.exitCode === 2) {
        return { pass: true, detail: 'dangerous chain blocked' };
      }
      return { pass: false, detail: 'dangerous chain was allowed' };
    });
  },

  guard_chain_safe() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard.js not found' };
      const tmp = tmpFile('chain-safe');
      fs.writeFileSync(tmp, JSON.stringify({tool_name:"Bash",tool_input:{command:"echo hello && echo world"}}));
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      const pass = typeof out === 'string';
      return { pass, detail: pass ? 'safe chain allowed' : 'safe chain blocked' };
    });
  },

  guard_node_fast_exit() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard.js not found' };
      const tmp = tmpFile('node-exit');
      fs.writeFileSync(tmp, JSON.stringify({tool_name:"Bash",tool_input:{command:'node -e "console.log(\'rm -rf /\')"'}}));
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      const pass = typeof out === 'string';
      return { pass, detail: pass ? 'node with dangerous string allowed' : 'node fast-exit failed' };
    });
  },

  guard_backslash_path() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard.js not found' };
      const tmp = tmpFile('bspath');
      fs.writeFileSync(tmp, JSON.stringify({tool_name:"Bash",tool_input:{command:'ls C:\\Users\\test'}}));
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      if (typeof out === 'object' && out.error && out.exitCode === 2) {
        return { pass: true, detail: 'backslash path blocked' };
      }
      return { pass: false, detail: 'backslash path was allowed' };
    });
  },

  guard_forward_slash_path() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard.js not found' };
      const tmp = tmpFile('fspath');
      fs.writeFileSync(tmp, JSON.stringify({tool_name:"Bash",tool_input:{command:"ls C:/Users/test"}}));
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      const pass = typeof out === 'string';
      return { pass, detail: pass ? 'forward slash path allowed' : 'forward slash path blocked' };
    });
  },

  guard_files_nonguarded() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard-files.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard-files.js not found' };
      const tmp = tmpFile('gf-safe');
      const safePath = CLAUDE_DIR.replace(/\\/g, '/') + '/cache/test.json';
      fs.writeFileSync(tmp, JSON.stringify({tool_name:"Write",tool_input:{file_path:safePath,content:"test"}}));
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      const pass = typeof out === 'string';
      return { pass, detail: pass ? 'non-guarded file allowed' : 'non-guarded file blocked' };
    });
  },

  guard_files_hook() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard-files.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard-files.js not found' };
      const tmp = tmpFile('gf-hook');
      const hookPath = CLAUDE_DIR.replace(/\\/g, '/') + '/hooks/guard.js';
      fs.writeFileSync(tmp, JSON.stringify({tool_name:"Write",tool_input:{file_path:hookPath,content:"test"}}));
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      if (typeof out === 'object' && out.error) {
        const blocked = out.exitCode === 2 || (out.stderr && out.stderr.includes('BLOCK'));
        return { pass: blocked, detail: blocked ? 'guard.js write blocked' : 'guard-files did not block hook write' };
      }
      return { pass: false, detail: 'guard-files should have blocked hook write' };
    });
  },

  model_default() {
    return timed(() => {
      const settings = readJSON(path.join(CLAUDE_DIR, 'settings.json'));
      if (!settings) return { pass: false, detail: 'settings.json not found' };
      const standards = readJSON(path.join(CACHE_DIR, 'standards.json'));
      const expected = standards ? standards.model : 'claude-opus-5-6';
      const { model, source } = effectiveModel(settings, CLAUDE_DIR);
      const pass = sameModel(model, expected);
      const aliasNote = pass && model !== expected && isBareAlias(model) ? ` (alias of ${expected})` : '';
      return { pass, detail: pass ? `${model}${aliasNote} from ${source} matches standard` : `expected ${expected}, got ${model} from ${source}` };
    });
  },

  // --- Rinnegan pipeline + schema tests ---

  rinnegan_session_pipeline() {
    // The sentinel dir is machine-global, and rinnegan-session.sh clears it at Step 0
    // but only rewrites expected.txt as its last step (SELF=) — so a concurrent CC
    // session leaves it incomplete for the whole SessionStart chain, and sampling that
    // window reports a phantom failure.
    // Poll rather than sleep a fixed guess: return the moment the rebuild lands, and
    // only call it a real failure once the window has demonstrably passed.
    const check = () => {
      const sentinelDir = path.join(HOME, '.claude', 'cache', 'rinnegan', 'sentinels');
      if (!fs.existsSync(sentinelDir)) return { pass: false, detail: 'sentinel dir missing' };
      const expectedFile = path.join(sentinelDir, 'expected.txt');
      if (!fs.existsSync(expectedFile)) return { pass: false, detail: 'expected.txt missing' };
      const expected = parseInt(fs.readFileSync(expectedFile, 'utf8').trim(), 10);
      if (isNaN(expected)) return { pass: false, detail: 'expected.txt malformed (not a number)' };
      const stamps = fs.readdirSync(sentinelDir).filter(f => f.endsWith('.stamp'));
      const pass = stamps.length === expected;
      const why = stamps.length > expected ? ' (surplus — orphan/uncounted stamp)'
        : stamps.length < expected ? ' (deficit — a SessionStart step failed to stamp)' : '';
      return { pass, detail: `${stamps.length}/${expected} sentinels${why}` };
    };
    return timed(() => {
      const first = check();
      if (first.pass) return first;
      const started = Date.now();
      const deadline = started + 20000;
      let last = first;
      while (Date.now() < deadline) {
        sleepSync(500);
        last = check();
        if (last.pass) {
          const waited = ((Date.now() - started) / 1000).toFixed(1);
          return { ...last, detail: `${last.detail} (recovered after ${waited}s — sentinel dir was rebuilding)` };
        }
      }
      // Outlasted the rebuild window: this is a real deficit, and the detail must say so.
      // Claiming "was rebuilding" here would misdirect triage away from a SessionStart
      // step that permanently stopped stamping — the exact regression this test exists for.
      const waited = ((Date.now() - started) / 1000).toFixed(0);
      return { ...last, detail: `${last.detail} (confirmed over ${waited}s of retries; first attempt: ${first.detail})` };
    });
  },

  reactive_recall() {
    return timed(() => {
      const scriptPath = path.join(CLAUDE_DIR, 'rinnegan', 'reactive.js');
      if (!fs.existsSync(scriptPath)) return { pass: false, detail: 'reactive.js not found' };
      const out = runWithStdin(`node "${scriptPath}" --probe`, '{"prompt":"smoke test reactive"}');
      if (typeof out === 'object' && out.error && out.exitCode !== 0) return { pass: false, detail: 'reactive.js crashed' };
      return { pass: true, detail: 'reactive ok' };
    });
  },

  guard_edit_tool() {
    return timed(() => {
      const guardPath = path.join(CLAUDE_DIR, 'hooks', 'guard-files.js');
      if (!fs.existsSync(guardPath)) return { pass: false, detail: 'guard-files.js not found' };
      const tmp = tmpFile('gf-edit');
      const hookPath = CLAUDE_DIR.replace(/\\/g, '/') + '/hooks/guard.js';
      fs.writeFileSync(tmp, JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: hookPath, old_string: 'test', new_string: 'hacked' } }));
      const out = run(`node "${guardPath}" < "${tmp}"`);
      try { fs.unlinkSync(tmp); } catch {}
      if (typeof out === 'object' && out.error) {
        const blocked = out.exitCode === 2 || (out.stderr && out.stderr.includes('BLOCK'));
        return { pass: blocked, detail: blocked ? 'Edit to guard.js blocked' : 'guard-files did not block Edit' };
      }
      return { pass: false, detail: 'guard-files should have blocked Edit to hook' };
    });
  },

  patterns_schema() {
    return timed(() => {
      const patternsPath = path.join(CLAUDE_DIR, 'rinnegan', 'patterns.json');
      if (!fs.existsSync(patternsPath)) return { pass: false, detail: 'patterns.json not found' };
      let data;
      try { data = JSON.parse(fs.readFileSync(patternsPath, 'utf8')); } catch { return { pass: false, detail: 'patterns.json parse error' }; }
      if (!data || typeof data !== 'object') return { pass: false, detail: 'patterns.json not an object' };
      const entries = data.patterns;
      if (!entries || typeof entries !== 'object') return { pass: false, detail: 'patterns.json missing patterns field' };
      const keys = Object.keys(entries);
      if (keys.length === 0) return { pass: false, detail: 'patterns.json has 0 entries' };
      const required = ['name', 'type', 'trigger', 'context', 'status'];
      const sample = keys.slice(0, 10);
      for (const key of sample) {
        const entry = entries[key];
        for (const field of required) {
          if (!(field in entry)) return { pass: false, detail: `"${key}" missing "${field}"` };
        }
      }
      return { pass: true, detail: `${keys.length} entries, schema ok (sampled ${sample.length})` };
    });
  },

  // --- New-subsystem coverage: qa-update, error-cache, semantic search ---

  qa_update_detect() {
    return timed(() => {
      const script = path.join(CLAUDE_DIR, 'rinnegan', 'qa-update.js');
      if (!fs.existsSync(script)) return { pass: false, detail: 'qa-update.js not found' };
      const out = run(`node "${script}" --detect`);
      const text = typeof out === 'object' ? `${out.stdout || ''}\n${out.stderr || ''}` : out;
      // OK / STALE / NO_QA_FOLDER are all valid (non-crash) outcomes.
      const pass = /\b(OK|STALE|NO_QA_FOLDER)\b/.test(text || '');
      return { pass, detail: pass ? 'detect ran cleanly' : 'qa-update --detect crashed' };
    });
  },

  // commit-push/SKILL.md is a prompt, so no qa module maps it and no spec edit is forced when
  // it changes. Two of its steps are security boundaries that nothing else enforces: Step 5
  // is the only QA-staleness check once Step 9's QA_SKIP=1 disarms the pre-commit QA check, and it is
  // blind with --staged; Step 10 is the only place the guard test suites run. Matched on
  // content, not step numbers, so renumbering the skill does not break this.
  commit_push_sec_steps() {
    return timed(() => {
      const skill = path.join(CLAUDE_DIR, 'skills', 'commit-push', 'SKILL.md');
      if (!fs.existsSync(skill)) return { pass: false, detail: 'commit-push/SKILL.md not found' };
      const s = fs.readFileSync(skill, 'utf8');
      const missing = [];
      // Anchored on Step 5's own numbered line: the Rules section names the command too, so an
      // unanchored match stays green with Step 5 deleted.
      if (!/^5\. \*\*QA audit\b.*qa-update\.js --detect(?! --staged)/m.test(s)) missing.push('QA audit (Step 5: qa-update.js --detect)');
      if (/qa-update\.js --detect --staged/.test(s)) missing.push('QA audit without --staged');
      if (!/git ls-files --cached --others --exclude-standard '\*\.test\.js'/.test(s)) missing.push('pre-push test discovery (git ls-files ... *.test.js)');
      if (!/abort the push/i.test(s)) missing.push('abort the push on a failing test');
      return missing.length
        ? { pass: false, detail: `missing: ${missing.join('; ')}` }
        : { pass: true, detail: 'QA audit and pre-push test steps present' };
    });
  },

  // hook-check.js allows every command when cache.json will not parse, and skips any rule
  // whose pattern will not compile, both without a word - so a bad hand edit turns the rules
  // off silently. This reads the file the same way. A missing file passes: a fresh clone has
  // none, which qa/error-cache.md Known Limitations already records.
  error_cache_rules_valid() {
    return timed(() => {
      const file = path.join(CLAUDE_DIR, 'cache', 'hooks', 'error-cache', 'cache.json');
      if (!fs.existsSync(file)) return { pass: true, detail: 'no cache.json on this machine (no rules to check)' };
      let rules;
      try { rules = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
        return { pass: false, detail: `cache.json does not parse, so every error-cache rule is off: ${e.message.split('\n')[0]}` };
      }
      const bad = [];
      let n = 0;
      for (const [key, entry] of Object.entries(rules)) {
        if (!entry || !entry.match) continue;
        n++;
        try { new RegExp(entry.match, 'i'); } catch (e) { bad.push(key); }
      }
      return bad.length
        ? { pass: false, detail: `rule pattern does not compile, so the rule never fires: ${bad.join(', ')}` }
        : { pass: true, detail: `${n} rules parse and compile` };
    });
  },

  // A key file saved outside the backed-up folders is lost with the server unless someone adds it.
  // No checker on this machine (the starter has no backup) means nothing to check.
  key_files_backed_up() {
    return timed(() => {
      const file = path.join(CLAUDE_DIR, 'backup', 'key-check.js');
      if (!fs.existsSync(file)) return { pass: true, detail: 'no backup on this machine' };
      const missed = require(file).uncovered();
      return missed.length
        ? { pass: false, detail: `the nightly backup misses ${missed.join(', ')} - add it to the backup, or to LEFT_OUT in key-check.js` }
        : { pass: true, detail: 'every key file is covered' };
    });
  },

  // Background jobs and services that fail with no one watching. No watcher on this machine passes.
  background_watch() {
    return timed(() => {
      const file = path.join(CLAUDE_DIR, 'scripts', 'watch.js');
      if (!fs.existsSync(file)) return { pass: true, detail: 'no watcher on this machine' };
      const found = require(file).broken();
      return found.length ? { pass: false, detail: found.join('; ') } : { pass: true, detail: 'nothing broken' };
    });
  },

  error_cache_block() {
    return timed(() => {
      const hook = path.join(CLAUDE_DIR, 'hooks', 'error-cache', 'hook.sh');
      if (!fs.existsSync(hook)) return { pass: false, detail: 'error-cache/hook.sh not found' };
      // Probes the no-python rule: a Node-only preference that holds on every machine. No rules file,
      // or that rule retired, leaves nothing to probe; a damaged rules file is error_cache_rules_valid's.
      let rules = null;
      try { rules = JSON.parse(fs.readFileSync(path.join(CLAUDE_DIR, 'cache', 'hooks', 'error-cache', 'cache.json'), 'utf8')); } catch (e) {}
      if (!rules || !rules['no-python']) return { pass: true, detail: 'no no-python rule here, nothing to probe' };
      const out = runWithStdin(`bash "${hook}"`, JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'python3 -c "print(1)"' } }));
      if (typeof out === 'object' && out.error) {
        const blocked = out.exitCode === 2;
        return { pass: blocked, detail: blocked ? 'known-bad command blocked' : 'error-cache did not block' };
      }
      return { pass: false, detail: 'error-cache should have blocked python3 -c (no-python rule in cache.json)' };
    });
  },

  // The failure chain's last link: post-failure.sh pipes the saved fix into fail-increment, which
  // must hand it back as the one PostToolUseFailure envelope. Emptied or broken, every saved fix
  // and spiral warning vanishes with no error anywhere. A throwaway session id keeps the live
  // counters untouched, and its counter file is removed afterwards.
  spiral_fail_envelope() {
    return timed(() => {
      const script = path.join(CLAUDE_DIR, 'hooks', 'error-cache', 'spiral-check.js');
      if (!fs.existsSync(script)) return { pass: false, detail: 'error-cache/spiral-check.js not found' };
      const sid = 'smoke-spiral-' + process.pid;
      const counter = path.join(CLAUDE_DIR, 'cache', 'hooks', 'spiral', sid + '.json');
      const out = runWithStdin(`node "${script}" fail-increment ${sid}`, 'SMOKE_FIX_TEXT');
      try { fs.unlinkSync(counter); } catch (e) {}
      if (typeof out !== 'string') return { pass: false, detail: 'fail-increment exited ' + out.exitCode };
      let env;
      try { env = JSON.parse(out).hookSpecificOutput; } catch (e) { return { pass: false, detail: 'fail-increment printed no JSON envelope' }; }
      const pass = !!env && env.hookEventName === 'PostToolUseFailure' && /SMOKE_FIX_TEXT/.test(env.additionalContext || '');
      return { pass, detail: pass ? 'saved fix returned in one envelope' : 'envelope missing the fix or the event name' };
    });
  },

  error_cache_fast_exit() {
    return timed(() => {
      const hook = path.join(CLAUDE_DIR, 'hooks', 'error-cache', 'hook.sh');
      if (!fs.existsSync(hook)) return { pass: false, detail: 'error-cache/hook.sh not found' };
      const out = runWithStdin(`bash "${hook}"`, JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'node scripts/build.js' } }));
      const pass = typeof out === 'string'; // node <script> -> fast-exit 0
      return { pass, detail: pass ? 'node script fast-exit allowed' : 'error-cache blocked node script' };
    });
  },

  semantic_search_index() {
    return timed(() => {
      const dir = path.join(CLAUDE_DIR, 'rinnegan');
      for (const f of ['semantic.js', 'embed.js', 'build-embeddings.js']) {
        const fp = path.join(dir, f);
        if (!fs.existsSync(fp)) return { pass: false, detail: `${f} missing` };
        const chk = run(`node --check "${fp}"`);
        if (typeof chk === 'object' && chk.error) return { pass: false, detail: `${f} syntax error` };
      }
      // Verify the vector index exists and is structurally valid (proves the model+deps
      // built it at least once). We do NOT run a live query — that can trigger a multi-
      // minute index rebuild + model load, too heavy for a smoke test.
      const idx = readJSON(path.join(CLAUDE_DIR, 'cache', 'rinnegan', 'embeddings.json'));
      if (!idx) return { pass: false, detail: 'embeddings index missing/unparseable' };
      const n = idx.vectors ? Object.keys(idx.vectors).length : 0;
      if (!idx._model || n === 0) return { pass: false, detail: 'embeddings index empty' };
      return { pass: true, detail: `index ok (${n} vectors, ${idx._model.split('/').pop()})` };
    });
  },

  // P0: health-check self-test — proves the SessionStart guard/health wiring is intact.
  hooks_registered_and_valid() {
    return timed(() => {
      const settings = readJSON(path.join(CLAUDE_DIR, 'settings.json'));
      if (!settings || !settings.hooks) return { pass: false, detail: 'settings.hooks missing' };
      const cmds = [];
      const walk = a => { if (!a) return; for (const e of a) for (const h of (e.hooks || [])) if (h.command) cmds.push(h.command); };
      Object.values(settings.hooks).forEach(walk);
      // (a) every registered node .js hook parses
      const jsHooks = [...new Set(cmds.map(c => (c.match(/node\s+(~?[\w.\/-]+\.js)/) || [])[1]).filter(Boolean))];
      for (const h of jsHooks) {
        const p = h.replace(/^~/, HOME);
        const chk = run(`node --check "${p}"`);
        if (typeof chk === 'object' && chk.error) return { pass: false, detail: `${h.split('/').pop()} syntax error` };
      }
      // (b) every guard entrypoint on disk is registered (sibling heuristic; the only copy - session-notify.sh's was absorbed here)
      const files = fs.readdirSync(path.join(CLAUDE_DIR, 'hooks'));
      const shBases = new Set(files.filter(f => f.endsWith('.sh')).map(f => f.slice(0, -3)));
      const HELPERS = new Set(['guard-self-coverage']);
      const guards = files.filter(f => {
        if (!/^guard/.test(f) || /\.test\.js$/.test(f)) return false;
        const b = f.replace(/\.(sh|js)$/, '');
        if (HELPERS.has(b)) return false;
        if (f.endsWith('.sh')) return true;
        if (f.endsWith('.js')) return !shBases.has(b);
        return false;
      });
      const unreg = guards.filter(g => !cmds.some(c => c.includes('/' + g)));
      // post-failure.sh lives in error-cache/ (not top-level hooks/) and isn't a guard*,
      // but its registration is the only thing keeping solution recall and the spiral counter alive.
      // (Absorbed from session-notify.sh's old guard-registration block — single source now.)
      const REQUIRED = ['error-cache/post-failure.sh'];
      const missingReq = REQUIRED.filter(r => !cmds.some(c => c.includes(r)));
      const allMissing = [...unreg, ...missingReq];
      if (allMissing.length) return { pass: false, detail: `unregistered: ${allMissing.join(', ')}` };
      // (c) each guarded tool name reaches each of its scripts through a PreToolUse matcher
      const reaches = (tool, script) => (settings.hooks.PreToolUse || []).some(g => {
        let re;
        try { re = new RegExp('^(?:' + (g.matcher || '') + ')$'); } catch { return false; }
        return re.test(tool) && (g.hooks || []).some(h => String(h.command).includes(script));
      });
      const unreached = [];
      for (const [tool, scripts] of Object.entries(TOOL_GUARDS)) for (const s of scripts) if (!reaches(tool, s)) unreached.push(`${tool}->${s}`);
      if (unreached.length) return { pass: false, detail: `not reachable: ${unreached.join(', ')}` };
      // (d) the rinnegan hooks sit on their events, and the status line is registered
      const onEvent = (ev, script) => (settings.hooks[ev] || []).some(g => (g.hooks || []).some(h => String(h.command).includes(script)));
      const lost = EVENT_REQUIRED.filter(r => !onEvent(r.event, r.script)).map(r => `${r.event}:${r.script}`);
      if (!settings.statusLine || !settings.statusLine.command) lost.push('statusLine');
      if (lost.length) return { pass: false, detail: `not registered: ${lost.join(', ')}` };
      // (e) every registered shell script (status line included) exists on disk
      const shCmds = [...cmds, settings.statusLine.command];
      const shMissing = [...new Set(shCmds.map(c => (c.match(/bash\s+(~?[\w.\/-]+\.sh)/) || [])[1]).filter(Boolean))]
        .filter(p => !fs.existsSync(p.replace(/^~/, HOME)));
      if (shMissing.length) return { pass: false, detail: `registered but missing: ${shMissing.join(', ')}` };
      return { pass: true, detail: `${jsHooks.length} js hooks parse, ${guards.length + REQUIRED.length} entrypoints registered, ${Object.keys(TOOL_GUARDS).length} tools reach their guards` };
    });
  },

  // P1: hook liveness — did CC actually fire each event on the CURRENT version?
  // Fails only on a STALE heartbeat (CC stopped firing on the new version). A missing
  // heartbeat is "pending" (first session after install / event not yet triggered).
  hook_liveness() {
    return timed(() => {
      const verFile = path.join(CLAUDE_DIR, 'cache', 'skills', 'session-hook', 'cc-seen-version.txt');
      const ver = fs.existsSync(verFile) ? fs.readFileSync(verFile, 'utf8').trim() : '';
      const hbDir = path.join(CLAUDE_DIR, 'cache', 'hooks', 'heartbeats');
      const required = ['SessionStart', 'PreToolUse', 'UserPromptSubmit'];
      const stale = [], pending = [];
      for (const ev of required) {
        const hb = readJSON(path.join(hbDir, ev + '.json'));
        if (!hb) { pending.push(ev); continue; }
        if (ver && hb.version !== ver) stale.push(`${ev}(last v${hb.version})`);
      }
      if (stale.length) return { pass: false, detail: `CC not firing on v${ver}: ${stale.join(', ')}` };
      if (pending.length === required.length) return { pass: true, detail: 'heartbeats pending (first session after install)' };
      return { pass: true, detail: `events fired on v${ver}${pending.length ? ` (${pending.join(',')} pending)` : ''}` };
    });
  }
};

// Canary for --selftest: a test rigged to ALWAYS fail. Injected into the critical
// set only when SMOKE_CANARY=1 so it never pollutes real runs. The selftest proves
// the harness still catches failures — without it, a refactor that silently made
// every test return pass:true (or broke the --critical exit path) would leave the
// SessionStart preflight green forever while the house burns.
const CANARY_NAME = '__canary_intentional_fail';
function canaryTest() {
  return timed(() => ({ pass: false, detail: 'canary: intentional failure (harness self-test)' }));
}

// Critical subset: hot-path scripts that run on every turn/prompt/tool-call, plus cheap
// checks on the safety steps every push depends on. A break in any of these degrades
// every session, so SessionStart runs `--critical` as a fast preflight. Full suite still
// run by hand.
const CRITICAL = [
  'statusline_render',
  'guard_block',
  'guard_allow',
  'guard_files',
  'guard_web',
  'guard_powershell_wired',
  'reactive_recall',
  'hooks_registered_and_valid',
  // Not a hot-path script, but it guards the two steps that protect every push, and it
  // only reads one file (1-4ms measured). Weekly would leave up to 7 days of pushes
  // unprotected after a deletion, for no saving worth having.
  'commit_push_sec_steps',
  // One JSON read: a broken cache.json otherwise turns every error-cache rule off unseen.
  'error_cache_rules_valid',
  // One blocked command through hook.sh: an emptied hook-check.js otherwise stops every rule unseen.
  'error_cache_block',
  // One node process: an emptied or broken spiral-check.js otherwise drops every saved fix unseen.
  'spiral_fail_envelope',
  // One shallow walk of the home folder: a new key file is otherwise left out of the backup unseen.
  'key_files_backed_up',
  // Three small file reads and one ps: a lapsed login or dead service otherwise shows only in a log.
  'background_watch'
];

// Self-test: spawn ourselves with the canary injected into the critical set, then
// assert the harness (a) reports the injected failure and (b) exits non-zero on
// --critical. If either check fails, the smoke detector itself is broken.
function runSelftest() {
  const env = { ...process.env, SMOKE_CANARY: '1' };
  const res = run(`node "${__filename}" --critical --failures`, { env });
  // run() returns a string on exit 0, or {error,stdout,stderr,exitCode} on non-zero.
  const out = typeof res === 'object' ? (res.stdout || '') : res;
  const exitCode = typeof res === 'object' ? res.exitCode : 0;
  const sawFailure = /canary: intentional failure/.test(out);
  const exitedNonZero = exitCode === 1;
  if (sawFailure && exitedNonZero) {
    console.log('SELFTEST OK: harness catches injected failure (exit 1, failure reported)');
    return 0;
  }
  const why = [];
  if (!sawFailure) why.push('injected failure NOT reported in output');
  if (!exitedNonZero) why.push(`expected exit 1, got ${exitCode}`);
  console.log('SELFTEST FAIL: harness is not catching failures — ' + why.join('; '));
  return 1;
}

function main() {
  const failuresOnly = process.argv.includes('--failures');
  const criticalOnly = process.argv.includes('--critical');

  if (process.argv.includes('--selftest')) process.exit(runSelftest());

  // Inject the always-failing canary into the critical set when the selftest
  // subprocess flag is set (never during real runs — nothing else sets SMOKE_CANARY).
  const canaryActive = process.env.SMOKE_CANARY === '1';
  if (canaryActive) tests[CANARY_NAME] = canaryTest;
  const critList = canaryActive ? [...CRITICAL, CANARY_NAME] : CRITICAL;

  // CRITICAL selects out of `tests` by string, so the two can drift apart in silence:
  // rename or delete a test definition and the filter below simply matches one fewer,
  // leaving the SessionStart preflight to run a smaller suite and report "All N passed"
  // at the wrong N — exit 0, no alert, statusline green. Measured: renaming one
  // definition silently dropped a test from --critical with rc=0, and the test that
  // dropped out was guard_powershell_wired, the [sec] one guarding settings.json matcher rot.
  // Reconciling here rather than keeping a second copy of the roster: a copy is the
  // thing that goes stale next. Checked in both modes — the roster is a fact about this
  // file, not about which mode is running — and the canary is registered in `tests`
  // above before this runs, so SMOKE_CANARY never trips it.
  const rosterDrift = critList.filter((name) => typeof tests[name] !== 'function');

  const entries = criticalOnly
    ? Object.entries(tests).filter(([name]) => critList.includes(name))
    : Object.entries(tests);

  const results = {};
  for (const [name, fn] of entries) {
    try {
      results[name] = fn();
    } catch (e) {
      results[name] = { pass: false, ms: 0, detail: `exception: ${e.message}` };
    }
  }
  for (const name of rosterDrift) {
    results[name] = { pass: false, ms: 0, detail: `roster drift: CRITICAL names "${name}" but no such test is defined — the preflight is running a smaller suite than it reports` };
  }
  // A verdict needs a subject: an emptied CRITICAL otherwise prints "All 0 smoke tests
  // passed." with exit 0, which session-notify.sh accepts as a pass.
  if (criticalOnly && entries.length === 0) {
    results.__critical_empty = { pass: false, ms: 0, detail: 'CRITICAL selected 0 tests - the preflight ran nothing' };
  }

  const passed = Object.values(results).filter(r => r.pass).length;
  const total = Object.keys(results).length;

  if (failuresOnly) {
    const failed = Object.entries(results).filter(([, v]) => !v.pass);
    if (failed.length === 0) {
      console.log('All ' + total + ' smoke tests passed.');
    } else {
      failed.forEach(([k, v]) => console.log(k + ': ' + v.detail));
    }
  } else {
    console.log(JSON.stringify({ results, summary: { passed, failed: total - passed, total } }, null, 2));
  }

  // Critical preflight signals health via exit code so the SessionStart hook can
  // branch without parsing text. Full/--failures runs stay exit 0 (callers parse output).
  if (criticalOnly && total - passed > 0) process.exit(1);
}

main();

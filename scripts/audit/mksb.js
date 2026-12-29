#!/usr/bin/env node
// mksb.js — build a sandbox HOME for an audit round from this repo's tracked files.
//
// Usage: node ~/.claude/scripts/audit/mksb.js <dir> fresh|full
//   fresh  tracked files only, as a new clone has them (checks.md C19)
//   full   also the gitignored data the SessionStart and prompt chains read (memory files,
//          rinnegan indexes and model, digests, the error-cache rules), so a behaviour pass sees
//          a realistic machine. The search model and rinnegan/node_modules are links to the live
//          folders: before a probe breaks a file in one, replace that link with a copy
// Both copy cache/security/advisories.json, so security-check.js in the sandbox never starts
// an osv.dev refresh, and cache/model-check/seen.json, without which model-check.js raises a
// standing REMIND: line and no sandbox run can reach zero alerts. Both add projects/demo, an empty git repo, for commit and cwd probes.
//
// It rebuilds <dir> from scratch, so it deletes only a folder it built itself (MARKER inside);
// any other existing folder is refused.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const [SB, MODE] = process.argv.slice(2);
const MARKER = '.mksb-sandbox';
if (!SB || !['fresh', 'full'].includes(MODE)) { console.error('usage: mksb.js <dir> fresh|full'); process.exit(2); }
const SRC = path.join(process.env.HOME, '.claude');
const sb = path.resolve(SB);
if (fs.existsSync(sb)) {
  if (!fs.existsSync(path.join(sb, MARKER))) { console.error(`refused: ${sb} exists and was not built by mksb.js`); process.exit(1); }
  fs.rmSync(sb, { recursive: true, force: true });
}
const D = path.join(sb, '.claude');
// Marker first, so a copy that fails halfway still leaves a folder the next run may rebuild.
fs.mkdirSync(sb, { recursive: true });
fs.writeFileSync(path.join(sb, MARKER), '');
const files = cp.execFileSync('git', ['-C', SRC, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
let copied = 0;
for (const f of files) {
  const s = path.join(SRC, f);
  if (!fs.existsSync(s)) continue; // deleted in the worktree, not yet committed
  fs.mkdirSync(path.dirname(path.join(D, f)), { recursive: true });
  fs.copyFileSync(s, path.join(D, f));
  fs.chmodSync(path.join(D, f), fs.statSync(s).mode);
  copied++;
}
fs.writeFileSync(path.join(sb, MARKER), '');
const copyIf = (from, to) => { try { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); } catch (e) {} };
copyIf(path.join(SRC, 'cache', 'security', 'advisories.json'), path.join(D, 'cache', 'security', 'advisories.json'));
copyIf(path.join(SRC, 'cache', 'model-check', 'seen.json'), path.join(D, 'cache', 'model-check', 'seen.json'));
if (MODE === 'full') {
  for (const f of ['ontology', 'patterns', 'references', 'solutions']) copyIf(path.join(SRC, 'rinnegan', f + '.json'), path.join(D, 'rinnegan', f + '.json'));
  for (const f of ['embeddings.json', 'graph-index.json', 'trigger-index.json', 'index-fingerprint.txt', 'lint.json', 'detected-tech.json', 'project-folders.json'])
    copyIf(path.join(SRC, 'cache', 'rinnegan', f), path.join(D, 'cache', 'rinnegan', f));
  // The error-cache rules: without them hook.sh runs with no rules and smoke error_cache_block fails.
  copyIf(path.join(SRC, 'cache', 'hooks', 'error-cache', 'cache.json'), path.join(D, 'cache', 'hooks', 'error-cache', 'cache.json'));
  if (fs.existsSync(path.join(SRC, 'rinnegan', 'digests'))) fs.cpSync(path.join(SRC, 'rinnegan', 'digests'), path.join(D, 'rinnegan', 'digests'), { recursive: true });
  // Linked, not copied: too large to repeat in every sandbox. A write through a link reaches the live folder.
  for (const dir of [['rinnegan', 'node_modules'], ['cache', 'rinnegan', 'models']])
    if (fs.existsSync(path.join(SRC, ...dir))) fs.symlinkSync(path.join(SRC, ...dir), path.join(D, ...dir));
}
const demo = path.join(sb, 'projects', 'demo');
fs.mkdirSync(demo, { recursive: true });
cp.execFileSync('git', ['init', '-q'], { cwd: demo });
fs.writeFileSync(path.join(demo, 'a.txt'), 'x\n');
console.log(`built ${sb} (${MODE}): ${copied} tracked files`);

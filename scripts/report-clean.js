#!/usr/bin/env node
// report-clean.js — remove personal details from a problem report before anyone sees a link.
//
// Usage: node ~/.claude/scripts/report-clean.js < report.txt > cleaned.txt
//        [--home <dir>] [--user <name>] [--projects <projects.json>]   (tests use these)
//
// Replaces, in this order: secrets (logins inside web addresses, JWTs, Bearer tokens, KEY=value,
// "password is ..." in plain words, known key shapes, long random strings) with <secret>; email
// addresses with <email>; the home folder (both slash styles, and any C:\Users\<x>, /Users/<x> or /home/<x>) with ~; the user's login, git name and git email
// with <user>; and every project name from rinnegan/projects.json with <project>. The tags the
// starter ships (dotfiles, clients) are kept: they name no one. What is left is the report the
// user is shown and asked about; nothing here sends anything.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');

const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const HOME = opt('--home') || os.homedir();
const PROJECTS = opt('--projects') || path.join(HOME, '.claude', 'rinnegan', 'projects.json');
const KEEP_TAGS = new Set(['dotfiles', 'clients']);

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const gitConfig = k => { try { return cp.execFileSync('git', ['config', '--get', k], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

function names() {
  const out = new Set();
  const add = v => { if (v && v.trim().length >= 3) out.add(v.trim()); };
  if (opt('--user')) add(opt('--user'));
  else {
    try { add(os.userInfo().username); } catch {}
    add(gitConfig('user.name'));
  }
  add(path.basename(HOME));
  return [...out];
}

function projectNames() {
  const out = new Set();
  try {
    const p = JSON.parse(fs.readFileSync(PROJECTS, 'utf8')).projects || {};
    for (const [tag, e] of Object.entries(p)) {
      if (KEEP_TAGS.has(tag)) continue;
      out.add(tag);
      for (const pat of (e && e.patterns) || []) { const s = String(pat).replace(/^\/+|\/+$/g, ''); if (s.length >= 3 && !KEEP_TAGS.has(s)) out.add(s); }
      if (e && e.description) { const d = String(e.description).replace(/\s*\(.*$/, '').trim(); if (d.length >= 3) out.add(d); }
    }
  } catch {}
  return [...out].sort((a, b) => b.length - a.length);
}

function clean(text) {
  let t = String(text);
  // Secrets first, so a key that contains a name is removed whole.
  t = t.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\/\s:@]+(?::[^\/\s@]*)?@/gi, '$1<secret>@');
  t = t.replace(/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+)?/g, '<secret>');
  t = t.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/-]+=*/g, '$1 <secret>');
  t = t.replace(/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|AUTH)[A-Z0-9_]*)\s*([=:])\s*(?!(?:Bearer|Basic) <secret>)("[^"]*"|'[^']*'|\S+)/gi, '$1$2<secret>');
  t = t.replace(/\b(password|passwd|passphrase|passcode|pin|api key|token|secret)(\s+(?:is|was)\s+|\s*[=:]\s*)("[^"]*"|'[^']*'|(?!<secret>)\S+)/gi, '$1$2<secret>');
  t = t.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bAKIA[0-9A-Z]{16}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAIza[0-9A-Za-z_-]{30,}/g, '<secret>');
  t = t.replace(/\b[A-Za-z0-9+\/_-]{40,}={0,2}/g, m => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '<secret>' : m));
  t = t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>');
  // The home folder in both slash styles, then any other user folder.
  const homes = [HOME, HOME.replace(/\\/g, '/'), HOME.replace(/\//g, '\\')];
  for (const h of [...new Set(homes)].sort((a, b) => b.length - a.length)) t = t.split(h).join('~');
  t = t.replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+/gi, '~').replace(/\/(?:Users|home)\/[^\/\s"']+/g, '~');
  for (const n of names()) t = t.replace(new RegExp('(?<![A-Za-z0-9])' + esc(n) + '(?![A-Za-z0-9])', 'gi'), '<user>');
  for (const p of projectNames()) t = t.replace(new RegExp('(?<![A-Za-z0-9-])' + esc(p) + '(?![A-Za-z0-9-])', 'gi'), '<project>');
  return t;
}

module.exports = { clean };
if (require.main === module) process.stdout.write(clean(fs.readFileSync(0, 'utf8')));

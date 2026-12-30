#!/usr/bin/env node
// Security advisory check for SessionStart.
//
//   node security-check.js --alerts   print SECURITY: lines from the cache (no network),
//                                     then start a detached --refresh if the cache is stale;
//                                     --all also prints the findings waiting on upstream
//   node security-check.js --refresh  query every source and rewrite the cache
//
// session-notify.sh only ever calls --alerts, so session start never waits on the network.
// A new finding therefore shows at the NEXT session start after the refresh that found it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const HOME = os.homedir();
const DIR = path.join(HOME, '.claude', 'cache', 'security');
const CACHE = path.join(DIR, 'advisories.json');
const LOCK = path.join(DIR, 'refresh.lock');
const PROJECTS = process.env.SECURITY_CHECK_PROJECTS || path.join(HOME, 'projects'); // env: test fixtures

const REFRESH_MS = 24 * 3600e3;     // one refresh per day for the whole machine
const LOCK_STALE_MS = 10 * 60e3;    // a crashed refresh stops blocking after this
const FETCH_TIMEOUT_MS = 20e3;      // per request
const SOURCE_STALE_MS = 3 * 86400e3; // a source failing this long raises its own alert
const KEV_WINDOW_DAYS = 7;          // CISA entries newer than this are "happening now"
const OSV_BATCH = 1000;             // OSV querybatch limit
const SEVERE = new Set(['CRITICAL', 'HIGH']);
const PROJECT_DEPTH = 4;            // ~/projects/<p>/<sub>/<sub>: nested apps such as app/ or tools/x/
const UPDATES_STALE_DAYS = 3;       // automatic Ubuntu updates silent this long raise an alert
// CISA entries checked by hand and found not to apply here, or fixed in every installed copy: CVE -> why. Each stays muted for good.
const CLEARED = new Map([]);
// Tools on this server and the laptop. Matched against CISA's vendorProject + product.
const WATCH = /node\.?js|next\.?js|vercel|supabase|microsoft windows|\bgit\b|github|chrom(e|ium)|visual studio code|\bnpm\b|anthropic|claude|linux kernel|ubuntu|canonical|openssh|openssl|\bsudo\b|tailscale|tmux|django|python|postgres/i;
// CLIs the workflow runs on, under the names OSV files them.
// Ubuntu's own packages (OpenSSH, OpenSSL, the kernel) are checkSystem's job.
const TOOLS = [
  ['npm', '@anthropic-ai/claude-code', 'claude', ['--version']],
  ['Go', 'github.com/cli/cli/v2', 'gh', ['--version']],
  ['Go', 'tailscale.com', 'tailscale', ['version']],
];

// The fix command printed at the end of an alert, for the user to run (the model reads alerts too, so
// each is worded as his step). Only these templates exist, and a name or version from outside data
// (npm, OSV) must match its pattern or no command is printed at all.
const NPM_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const HAS_APT = fs.existsSync('/usr/bin/apt'); // false on Fedora, Arch, a Mac: no apt to ask or to name
const youRun = (cmd) => ` - you run: ! ${cmd}`;
const TOOL_UPDATE = new Map(); // where -> { name, latest } for a global npm tool with a newer release

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// ── semver compare (x.y.z, prerelease tags ignored) ──
const parts = (v) => String(v).replace(/^v/, '').split(/[.+-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
const cmp = (a, b) => { const x = parts(a), y = parts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

async function getJson(url, body) {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

// ── 1. Node.js: any newer release in my major line flagged security:true ──
async function checkNode(mine = process.version) {
  const major = parts(mine)[0];
  const releases = await getJson('https://nodejs.org/dist/index.json');
  const line = releases.filter((r) => parts(r.version)[0] === major && cmp(r.version, mine) > 0);
  if (!line.some((r) => r.security)) return [];
  const latest = line.reduce((a, r) => (cmp(r.version, a.version) > 0 ? r : a));
  return [`Node ${mine} is missing security fixes - upgrade to ${latest.version}` + (HAS_APT && SEMVER.test(String(latest.version).replace(/^v/, '')) ? youRun('sudo apt-get install --only-upgrade nodejs') : '')];
}

// ── 2. Everything installed, via OSV.dev ──
// Every package in every lockfile, indirect ones included: supply-chain attacks arrive
// through those. Plus Python pins, the global npm tools and the CLIs above. Versions are
// what is installed, never a range. Keys are "ecosystem|name|version" -> Set(where).
function addDep(byPkg, eco, name, version, where) {
  const key = `${eco}|${name}|${version}`;
  if (!byPkg.has(key)) byPkg.set(key, new Set());
  byPkg.get(key).add(where);
}

// "key\twhere" -> the package each lockfile copy sits inside ("name@version"), or null for a
// top-level copy, which the project can bump itself.
const COPIES = new Map();
const nameAt = (k) => k.slice(k.lastIndexOf('node_modules/') + 'node_modules/'.length);

function readLock(byPkg, file, where) {
  const lock = readJson(file);
  const pkgs = (lock && lock.packages) || {};
  for (const [k, v] of Object.entries(pkgs)) {
    if (!k.includes('node_modules/') || !v.version || v.link) continue;
    const name = nameAt(k);
    addDep(byPkg, 'npm', name, v.version, where);
    const pk = k.slice(0, k.lastIndexOf('node_modules/') - 1);
    const parent = pk.includes('node_modules/') && pkgs[pk] && pkgs[pk].version ? `${nameAt(pk)}@${pkgs[pk].version}` : null;
    const c = `npm|${name}|${v.version}\t${where}`;
    if (!COPIES.has(c)) COPIES.set(c, []);
    COPIES.get(c).push(parent);
  }
}

// A compiled program inside a global tool hides the packages built into it: none of them leaves a
// package.json to read, so the tool would look clean. Recognised by the first bytes of each file in
// a package's bin/ folder (ELF, Mach-O, Windows); a script such as vc.js does not count.
const COMPILED = new Map(); // where -> [package names that ship a compiled program]
const NATIVE = /^(7f454c46|feedfac[ef]|c[ef]faedfe|cafebabe|4d5a)/;
function compiledIn(dir) {
  const found = [];
  const head = (f) => { try { const fd = fs.openSync(f, 'r'), b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); return b.toString('hex'); } catch { return ''; } };
  const kids = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  const visit = (p) => {
    const pkg = readJson(path.join(p, 'package.json'));
    if (pkg && pkg.name && kids(path.join(p, 'bin')).some((b) => NATIVE.test(head(path.join(p, 'bin', b))))) found.push(pkg.name);
    for (const e of kids(path.join(p, 'node_modules'))) {
      if (e.startsWith('.')) continue;
      const q = path.join(p, 'node_modules', e);
      if (e.startsWith('@')) for (const f of kids(q)) visit(path.join(q, f)); else visit(q);
    }
  };
  visit(dir);
  return found;
}

const LATEST = new Map();
function npmLatest(name) {
  if (!LATEST.has(name)) {
    let v = null;
    try { v = execFileSync('npm', ['view', name, 'version'], { encoding: 'utf8', timeout: FETCH_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch {}
    LATEST.set(name, v);
  }
  return LATEST.get(name);
}

// A copy that sits only inside packages already at their latest release waits on upstream:
// nothing here can fix it, so it is kept off the statusline. Returns null for that case, else
// the update that would move it ('' when the copy is top-level or npm could not be asked).
function upstreamUpdate(key, where) {
  const parents = COPIES.get(`${key}\t${where}`);
  if (!parents || parents.includes(null)) return '';
  const updates = [...new Set(parents)].map((p) => {
    const at = p.lastIndexOf('@'), name = p.slice(0, at), latest = npmLatest(name);
    if (!latest) return '';
    return cmp(latest, p.slice(at + 1)) > 0 ? `update ${name} to ${latest}` : null;
  });
  return updates.every((u) => u === null) ? null : updates.filter(Boolean).join(', ');
}

function readRequirements(byPkg, file, where) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const m of text.matchAll(/^\s*([A-Za-z0-9._-]+)(?:\[[^\]]*\])?\s*==\s*([^\s;#]+)/gm)) addDep(byPkg, 'PyPI', m[1], m[2], where);
}

// A global install has no lockfile: read each package.json under node_modules, nested ones too.
function readTree(byPkg, dir, where) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.name.startsWith('@')) { readTree(byPkg, p, where); continue; }
    const pkg = readJson(path.join(p, 'package.json'));
    if (pkg && pkg.name && pkg.version) addDep(byPkg, 'npm', pkg.name, pkg.version, where);
    readTree(byPkg, path.join(p, 'node_modules'), where);
  }
}

function walkProject(byPkg, dir, where, depth) {
  readLock(byPkg, path.join(dir, 'package-lock.json'), where);
  readRequirements(byPkg, path.join(dir, 'requirements.txt'), where);
  if (depth >= PROJECT_DEPTH) return;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') walkProject(byPkg, path.join(dir, e.name), where, depth + 1);
  }
}

const MALICIOUS_ONLY = new Set(); // places whose ordinary bugs nobody here can fix

function collectDeps() {
  const byPkg = new Map();
  let dirs = [];
  try { dirs = fs.readdirSync(PROJECTS, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')); } catch {}
  for (const d of dirs) walkProject(byPkg, path.join(PROJECTS, d.name), d.name, 1);
  if (process.env.SECURITY_CHECK_PROJECTS) return byPkg; // a test fixture checks its projects only
  readLock(byPkg, path.join(HOME, '.claude', 'rinnegan', 'package-lock.json'), 'rinnegan');
  readLock(byPkg, path.join(HOME, '.claude', 'scripts', 'thumb', 'package-lock.json'), 'console image helper');
  readLock(byPkg, path.join(HOME, '.claude', 'mailbrief', 'package-lock.json'), 'mail reader');
  readLock(byPkg, path.join(HOME, 'tools', 'sketchy', 'package-lock.json'), 'sketchy');
  // A global tool's bundled packages are fixed only by a new release of the tool, so their bugs
  // count only when one exists: an up-to-date tool would alert with nothing to act on. Malicious
  // packages count either way, since a hijacked release is itself the latest one.
  let root = null;
  try { root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(); } catch {}
  let tops = [];
  try { tops = fs.readdirSync(root).flatMap((e) => (e.startsWith('@') ? fs.readdirSync(path.join(root, e)).map((f) => `${e}/${f}`) : [e])); } catch {}
  for (const name of tops.filter((n) => !n.startsWith('.'))) {
    const installed = (readJson(path.join(root, name, 'package.json')) || {}).version;
    let latest = null;
    try { latest = execFileSync('npm', ['view', name, 'version'], { encoding: 'utf8', timeout: FETCH_TIMEOUT_MS }).trim(); } catch {} // offline: check it anyway
    if (!installed) continue;
    const current = latest && cmp(latest, installed) <= 0;
    const where = `global npm tool ${name}${current ? '' : latest ? ` (update to ${latest})` : ''}`;
    if (current) MALICIOUS_ONLY.add(where);
    else if (latest && NPM_NAME.test(name) && SEMVER.test(latest)) TOOL_UPDATE.set(where, { name, latest });
    addDep(byPkg, 'npm', name, installed, where);
    readTree(byPkg, path.join(root, name, 'node_modules'), where);
    const compiled = compiledIn(path.join(root, name));
    if (compiled.length) COMPILED.set(where, compiled);
  }
  for (const [eco, name, cmd, args] of TOOLS) {
    let v = null;
    try { v = (execFileSync(cmd, args, { encoding: 'utf8', timeout: FETCH_TIMEOUT_MS }).match(/\d+\.\d+\.\d+/) || [])[0]; } catch {} // not installed here
    if (v) addDep(byPkg, eco, name, v, 'server tools');
  }
  return byPkg;
}

function fixedVersion(vuln, eco, name, installed) {
  const fixes = [];
  for (const a of vuln.affected || []) {
    if (!a.package || a.package.name.toLowerCase() !== name.toLowerCase() || a.package.ecosystem !== eco) continue;
    for (const r of a.ranges || []) for (const e of r.events || []) if (e.fixed) fixes.push(e.fixed);
  }
  const ahead = fixes.filter((f) => cmp(f, installed) > 0).sort(cmp);
  return ahead[0] || null;
}

async function checkPackages() {
  const byPkg = collectDeps();
  const keys = [...byPkg.keys()];
  const hits = new Map(); // key -> [vuln ids]
  for (let i = 0; i < keys.length; i += OSV_BATCH) {
    const chunk = keys.slice(i, i + OSV_BATCH);
    const queries = chunk.map((k) => {
      const [ecosystem, name, version] = k.split('|');
      return { package: { name, ecosystem }, version };
    });
    const res = await getJson('https://api.osv.dev/v1/querybatch', { queries });
    (res.results || []).forEach((r, j) => { if (r.vulns && r.vulns.length) hits.set(chunk[j], r.vulns.map((v) => v.id)); });
  }
  // A MAL- entry is a package published to attack whoever installs it. OSV gives those no
  // severity, so they skip the severity filter and are never fetched for one.
  const isMal = (id) => id.startsWith('MAL-');
  const details = new Map();
  for (const id of new Set([...hits.values()].flat())) if (!isMal(id)) details.set(id, await getJson(`https://api.osv.dev/v1/vulns/${id}`));
  const severity = (v) => String((v.database_specific || {}).severity).toUpperCase();

  // One line per place, so a project with many bad packages is still one alert.
  const byWhere = new Map(); // where -> { malicious, critical, items[] }
  const waiting = new Map(); // where -> [items] kept off the statusline
  for (const [key, ids] of hits) {
    const [eco, name, version] = key.split('|');
    const malicious = ids.some(isMal);
    const severe = ids.map((id) => details.get(id)).filter((v) => v && SEVERE.has(severity(v)));
    if (!malicious && !severe.length) continue;
    const fix = severe.map((v) => fixedVersion(v, eco, name, version)).filter(Boolean).sort(cmp).pop();
    for (const where of byPkg.get(key)) {
      // An up-to-date global tool waits on its own next release, so its bugs stay listed under --all.
      const toolCurrent = !malicious && MALICIOUS_ONLY.has(where);
      const update = malicious || toolCurrent ? '' : upstreamUpdate(key, where);
      if (toolCurrent || update === null) {
        const inside = toolCurrent ? '' : ` inside ${[...new Set(COPIES.get(`${key}\t${where}`))].join(', ')}`;
        if (!waiting.has(where)) waiting.set(where, []);
        waiting.get(where).push(`${name} ${version}->${fix || 'no fix yet'}${inside}`);
        continue;
      }
      if (!byWhere.has(where)) byWhere.set(where, { malicious: false, critical: false, items: [] });
      const w = byWhere.get(where);
      w.malicious = w.malicious || malicious;
      w.critical = w.critical || severe.some((v) => severity(v) === 'CRITICAL');
      w.items.push(malicious ? `${name} ${version} (MALICIOUS)` : `${name} ${version}->${fix || 'no fix yet'}${update ? ` (${update})` : ''}`);
    }
  }
  const lines = [...byWhere].sort().map(([where, w]) => (w.malicious
    ? `${where} has a MALICIOUS package installed - remove it and rotate this machine's keys: ${w.items.sort().join(', ')}`
    : `${where} has ${w.critical ? 'CRITICAL' : 'high'} package bugs: ${w.items.sort().join(', ')}` +
      (TOOL_UPDATE.has(where) ? youRun(`npm i -g ${TOOL_UPDATE.get(where).name}@${TOOL_UPDATE.get(where).latest}`) : '')));
  lines.waiting = [...waiting].sort().map(([where, items]) => `${where}: ${items.sort().join(', ')} - no newer release yet`);
  for (const [where, names] of COMPILED) lines.waiting.push(`${where}: ships a compiled program (${names.join(', ')}) - the packages inside it cannot be checked`);
  lines.waiting.sort();
  return lines;
}

// ── 3. This server's own Ubuntu updates, read locally (nothing is sent anywhere) ──
// Ubuntu's security pocket is the authority on what is patched. OSV's Ubuntu feed was
// rejected: it lists every unfixed CVE as well, over a thousand entries on a patched server.
const STAMPS = '/var/lib/apt/periodic';
// From their makers' own apt repositories, which unattended-upgrades does not cover. OSV carries few
// of Tailscale's advisories and rates few of gh's, so any newer release counts.
const BY_HAND = ['tailscale', 'gh'];
function checkSystem() {
  if (process.platform !== 'linux' || !HAS_APT) return [];
  const out = [];
  const age = (f) => { try { return Date.now() - fs.statSync(path.join(STAMPS, f)).mtimeMs; } catch { return null; } };
  const ran = age('unattended-upgrades-stamp');
  if (ran === null) out.push('automatic Ubuntu security updates are not set up (no unattended-upgrades stamp)');
  else if (ran > UPDATES_STALE_DAYS * 86400e3) out.push(`automatic Ubuntu security updates have not run for ${Math.floor(ran / 86400e3)} days`);
  // Pending security updates only count once the automatic run has had its chance at them:
  // between the daily list refresh and the upgrade run they are expected.
  const lists = age('update-success-stamp');
  if (ran !== null && lists !== null && ran < lists) {
    const pending = execFileSync('apt', ['list', '--upgradable'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').filter((l) => /-security[ ,]/.test(l)).map((l) => l.split('/')[0]);
    if (pending.length) out.push(`the last automatic run left ${pending.length} Ubuntu security updates uninstalled: ${pending.slice(0, 5).join(', ')}${pending.length > 5 ? ', ...' : ''}` + youRun('sudo unattended-upgrade'));
  }
  const newer = execFileSync('apt', ['list', '--upgradable'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\n').map((l) => l.match(/^([a-z0-9.+-]+)\/\S+ ([\w.+~:-]+) .*upgradable from: ([\w.+~:-]+)\]/)).filter((m) => m && BY_HAND.includes(m[1]));
  if (newer.length) out.push(`newer releases that do not install by themselves: ${newer.map((m) => `${m[1]} ${m[3]}->${m[2]}`).join(', ')}` + youRun(`sudo apt-get install --only-upgrade ${newer.map((m) => m[1]).join(' ')}`));
  if (fs.existsSync('/var/run/reboot-required')) {
    let pkgs = [];
    try { pkgs = [...new Set(fs.readFileSync('/var/run/reboot-required.pkgs', 'utf8').split('\n').filter(Boolean))]; } catch {}
    out.push(`server needs a restart to finish security updates${pkgs.length ? ' (' + pkgs.slice(0, 3).join(', ') + ')' : ''}` + youRun('sudo reboot'));
  }
  return out;
}

// ── 4. CISA known-exploited list: recent entries touching tools on this machine ──
// A kernel version as [major, minor, patch, abi]: '6.8.0-147-generic' and Ubuntu's '6.8.0-124.124'.
const kernelKey = (v) => (String(v).match(/^(\d+)\.(\d+)\.(\d+)-(\d+)/) || []).slice(1).map(Number);
const osCodename = () => { try { return fs.readFileSync('/etc/os-release', 'utf8').match(/^VERSION_CODENAME=(\S+)/m)?.[1] || null; } catch { return null; } };

// True only when Ubuntu says this release's kernel line is fixed at or below the running kernel.
// Anything unconfirmed (not fixed yet, other kernel line, fetch failure) returns false and alerts.
async function kernelFixed(cve, kernel, codename) {
  const mine = kernelKey(kernel);
  if (mine.length !== 4 || !codename) return false;
  let doc; try { doc = await getJson(`https://ubuntu.com/security/cves/${encodeURIComponent(cve)}.json`); } catch { return false; }
  const names = new Set(['linux', `linux-hwe-${mine[0]}.${mine[1]}`]);
  for (const p of doc.packages || []) {
    if (!names.has(p.name)) continue;
    const st = (p.statuses || []).find((s) => s.release_codename === codename);
    const fix = st?.status === 'released' ? kernelKey(st.description) : [];
    if (fix.length !== 4 || fix[0] !== mine[0] || fix[1] !== mine[1]) continue;
    return fix[2] < mine[2] || (fix[2] === mine[2] && fix[3] <= mine[3]);
  }
  return false;
}

async function checkKev(days = KEV_WINDOW_DAYS, kernel = os.release(), codename = osCodename()) {
  const feed = await getJson('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json');
  const since = Date.now() - days * 86400e3;
  const counts = new Map();
  for (const v of feed.vulnerabilities || []) {
    if (Date.parse(v.dateAdded) < since) continue;
    if (CLEARED.has(v.cveID)) continue;
    const label = `${v.vendorProject} ${v.product}`;
    if (!WATCH.test(label)) continue;
    if (/linux kernel/i.test(label) && process.platform === 'linux' && await kernelFixed(v.cveID, kernel, codename)) continue;
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  if (!counts.size) return [];
  const list = [...counts].map(([l, n]) => (n > 1 ? `${l} x${n}` : l)).join(', ');
  return [`actively exploited now (CISA, last ${days} days): ${list} - update these`];
}

const SOURCES = { node: checkNode, packages: checkPackages, system: checkSystem, kev: checkKev };

// A failed source keeps its previous findings and its previous okAt, so one bad fetch
// neither clears a standing alert nor counts as a clean check.
async function refresh() {
  const prev = readJson(CACHE) || { sources: {} };
  const out = { refreshedAt: Date.now(), sources: {} };
  for (const [name, fn] of Object.entries(SOURCES)) {
    const old = prev.sources[name] || {};
    try {
      const lines = await fn();
      out.sources[name] = { okAt: Date.now(), lines, waiting: lines.waiting || [] };
    } catch (e) {
      out.sources[name] = { okAt: old.okAt || null, lines: old.lines || [], waiting: old.waiting || [], error: String(e.message || e).slice(0, 200) };
    }
  }
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(CACHE + '.tmp', JSON.stringify(out, null, 2));
  fs.renameSync(CACHE + '.tmp', CACHE);
}

// Take the lock atomically ('wx' fails if it exists). Only the session that wins starts a
// refresh; the others see the lock and move on.
function takeLock() {
  fs.mkdirSync(DIR, { recursive: true });
  try {
    if (Date.now() - fs.statSync(LOCK).mtimeMs > LOCK_STALE_MS) fs.rmSync(LOCK, { force: true });
  } catch {}
  try { fs.closeSync(fs.openSync(LOCK, 'wx')); return true; } catch { return false; }
}

function alerts(all) {
  const cache = readJson(CACHE);
  if (cache) {
    for (const [name, s] of Object.entries(cache.sources || {})) {
      for (const l of s.lines || []) console.log(`SECURITY: ${l}`);
      if (all) for (const l of s.waiting || []) console.log(`WAITING ON UPSTREAM: ${l}`);
      // No error on a stale source means the refresh keeps dying before it can record one.
      if (s.okAt ? Date.now() - s.okAt > SOURCE_STALE_MS : s.error) {
        console.log(`SECURITY: ${name} check has not succeeded ${s.okAt ? 'since ' + new Date(s.okAt).toISOString().slice(0, 10) : 'yet'} - ${s.error || 'the daily refresh is not finishing'}`);
      }
    }
  }
  // No cache yet is a fresh install: silent this session, filled by the refresh below.
  const stale = !cache || Date.now() - (cache.refreshedAt || 0) > REFRESH_MS;
  if (stale && takeLock()) {
    spawn(process.execPath, [__filename, '--refresh'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
  console.log('CHECKED'); // the verdict: session-notify.sh reads a run without it as a failed check
}

module.exports = { checkNode, checkPackages, checkSystem, checkKev, kernelFixed, collectDeps, compiledIn, cmp, NPM_NAME, SEMVER };
const mode = require.main === module ? process.argv[2] : 'library';
if (mode === 'library') {
  // required by a test: run nothing
} else if (mode === '--refresh') {
  refresh().catch(() => {}).finally(() => fs.rmSync(LOCK, { force: true }));
} else if (mode === '--alerts') {
  alerts(process.argv[3] === '--all');
} else {
  console.error('usage: security-check.js --alerts [--all] | --refresh');
  process.exit(2);
}

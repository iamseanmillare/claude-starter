#!/usr/bin/env node
// Tests report-clean.js on a fixture report holding one of each personal detail it removes.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'report-clean-'));
const projects = path.join(tmp, 'projects.json');
fs.writeFileSync(projects, JSON.stringify({ projects: {
  dotfiles: { patterns: ['/.claude'] },
  clients: { patterns: ['/clients'] },
  'acme-co': { patterns: ['/acme-co'], parent: 'clients', description: 'Acme Co (client)' },
} }));

// Fake keys, built from pieces so no secret scanner reads this file as holding one.
const FAKE_SK = ['sk', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');
const FAKE_GH = ['ghp', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'].join('_');
const JWT_HEAD = ['ey', 'JhbGciOiJIUzI1NiJ9'].join('');
const FAKE_JWT = [JWT_HEAD, ['ey', 'JzdWIiOiJ4In0'].join(''), 'c2lnbmF0dXJl'].join('.');

const report = [
  'Error: Cannot find module C:\\Users\\jordan\\.claude\\hooks\\x.js',
  'also at /home/jordan/.claude/hooks/x.js and C:/Users/jordan/projects/acme-co/app.js',
  'and /Users/someoneelse/notes.txt',
  'contact jordan.lee@example.com, logged in as jordan',
  'OPENAI_API_KEY=' + FAKE_SK,
  'header: Authorization: Bearer ' + JWT_HEAD + '.payload.sig',
  'token ' + FAKE_GH,
  'random 9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928',
  'client Acme Co folder acme-co',
  'my password is hunter2 and the pin: 4821',
  'jwt ' + FAKE_JWT + ' here',
  'clone https://bob:s3cret@example.org/repo.git and https://jordan@github.com/o/r.git',
  'kept: ~/.claude/dotfiles and clients, exit code 1',
].join('\n');

const out = cp.execFileSync(process.execPath, [path.join(__dirname, 'report-clean.js'),
  '--home', 'C:\\Users\\jordan', '--user', 'jordan', '--projects', projects], { input: report, encoding: 'utf8' });

let failed = 0;
function check(name, fn) { try { fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); } }

check('user name gone', () => assert(!/jordan/i.test(out), out));
check('other user folder gone', () => assert(!/someoneelse/.test(out), out));
check('email gone', () => assert(!/example\.com/.test(out) && /<email>/.test(out)));
check('KEY=value gone', () => assert(!out.includes(FAKE_SK) && /OPENAI_API_KEY=<secret>/.test(out)));
check('Bearer token gone', () => assert(!out.includes(JWT_HEAD) && /Bearer <secret>/.test(out)));
check('github token gone', () => assert(!out.includes(FAKE_GH)));
check('long random string gone', () => assert(!/9f8e7d6c5b4a3928170/.test(out)));
check('project tag and client name gone', () => assert(!/acme/i.test(out) && /<project>/.test(out)));
check('plain-words password and pin gone', () => assert(!/hunter2|4821/.test(out) && /password is <secret>/.test(out), out));
check('whole JWT gone', () => assert(!out.includes(JWT_HEAD) && /jwt <secret> here/.test(out), out));
check('login inside a web address gone', () => assert(!/bob|s3cret/.test(out) && /https:\/\/<secret>@example\.org\/repo\.git/.test(out) && /https:\/\/<secret>@github\.com\/o\/r\.git/.test(out), out));
check('home becomes ~', () => assert(/Cannot find module ~\\\.claude\\hooks\\x\.js/.test(out), out));
check('shipped tags and the rest kept', () => assert(/kept: ~\/\.claude\/dotfiles and clients, exit code 1/.test(out), out));

fs.rmSync(tmp, { recursive: true, force: true });
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');

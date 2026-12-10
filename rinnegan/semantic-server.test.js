#!/usr/bin/env node
/**
 * semantic-server.test.js — the background search service answers exactly as semantic.js
 * does in-process, starts itself, recovers from a dead socket, never runs twice, never serves
 * a redirected HOME, and exits when idle.
 *
 * Runs the real model against the live index, so it needs cache/rinnegan/embeddings.json and
 * skips (exit 0, says so) on a machine that has none. Every server here uses a temp socket
 * (RINNEGAN_SEMANTIC_SOCK) and is killed at the end, so the live service is never touched.
 */

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const DIR = __dirname;
const INDEX = path.join(os.homedir(), '.claude', 'cache', 'rinnegan', 'embeddings.json');
if (!fs.existsSync(INDEX)) { console.log('SKIP semantic-server.test.js: no embeddings index on this machine'); process.exit(0); }

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'semsrv-'));
const SOCK = path.join(TMP, 's.sock');
const ENV = { ...process.env, RINNEGAN_SEMANTIC_SOCK: SOCK, RINNEGAN_SEMANTIC_IDLE_MS: '60000' };
const QUERY = ['commit got blocked by the qa guard', '--json', '--no-refresh', '--top', '5', '--threshold', '0.3', '--decision-slots', '2'];
const children = [];
let failed = 0;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const client = (env, args = QUERY) => spawnSync(process.execPath, [path.join(DIR, 'semantic.js'), ...args], { env, encoding: 'utf8' });
const inProcess = (args = QUERY) => client({ ...ENV, RINNEGAN_SEMANTIC_SERVER: '0' }, args);
function startServer(env = ENV) {
  const c = spawn(process.execPath, [path.join(DIR, 'semantic-server.js')], { env, stdio: 'ignore' });
  children.push(c);
  c.exited = new Promise(r => c.on('exit', code => r(code)));
  return c;
}
function raw(line) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const s = net.createConnection(SOCK);
    s.on('connect', () => s.write(line));
    s.on('data', d => { buf += d; });
    s.on('end', () => resolve(JSON.parse(buf)));
    s.on('error', reject);
  });
}
const live = () => new Promise(r => { const s = net.createConnection(SOCK); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
async function waitLive(ms = 20000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await live()) return true; return false; }
function killOurs() {
  for (const pid of fs.readdirSync('/proc').filter(p => /^\d+$/.test(p))) {
    try {
      if (!fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('semantic-server.js')) continue;
      if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes('RINNEGAN_SEMANTIC_SOCK=' + SOCK)) process.kill(Number(pid));
    } catch (e) { /* exited, or not ours to read */ }
  }
}
async function check(name, fn) {
  try { await fn(); console.log('PASS', name); }
  catch (e) { failed++; console.log('FAIL', name, '-', e.message); }
}
function eq(a, b, what) { if (a !== b) throw new Error(`${what}: ${JSON.stringify(a).slice(0, 120)} !== ${JSON.stringify(b).slice(0, 120)}`); }

(async () => {
  const expected = inProcess();
  eq(expected.status, 0, 'in-process exit code');

  await check('with no server, the client answers in-process and starts one', async () => {
    const r = client(ENV);
    eq(r.stdout, expected.stdout, 'client output');
    if (!(await waitLive())) throw new Error('no server came up on the socket');
  });

  await check('the server reply is byte-identical to the in-process answer', async () => {
    const r = await raw(JSON.stringify({ args: QUERY }) + '\n');
    eq(r.code, 0, 'code'); eq(r.out, expected.stdout, 'out');
    const viaClient = client(ENV);
    eq(viaClient.stdout, expected.stdout, 'client output through the server');
  });

  await check('a usage error keeps its exit code through the server', async () => {
    const r = client(ENV, ['--json']);
    eq(r.status, inProcess(['--json']).status, 'exit code');
  });

  await check('a request that is not an array of strings is refused, not run', async () => {
    eq((await raw(JSON.stringify({ args: 'rm -rf /' }) + '\n')).code, 2, 'string args');
    eq((await raw('not json\n')).code, 2, 'not json');
  });

  await check('a second server started beside a live one exits and leaves the first serving', async () => {
    const second = startServer();
    eq(await second.exited, 0, 'second server exit code');
    if (!(await live())) throw new Error('first server stopped answering');
  });

  // Ends the auto-started server, found by the socket in its environment so a live service on
  // the real socket is never touched: a dead socket file is what a crashed server leaves behind.
  killOurs();
  await sleep(500);

  await check('a leftover socket file with nobody listening is replaced', async () => {
    try { fs.unlinkSync(SOCK); } catch (e) {}
    fs.writeFileSync(SOCK, '');
    const c = startServer();
    if (!(await waitLive())) throw new Error('server did not take over the stale socket');
    c.kill(); await c.exited;
  });

  await check('a redirected HOME never starts or uses a server', async () => {
    try { fs.unlinkSync(SOCK); } catch (e) {}
    const r = client({ ...ENV, HOME: TMP });
    eq(r.status, 0, 'exit code');
    await sleep(3000);
    if (fs.existsSync(SOCK)) throw new Error('a server was started for the fake home');
  });

  await check('an idle server exits and removes its socket', async () => {
    const c = startServer({ ...ENV, RINNEGAN_SEMANTIC_IDLE_MS: '1500' });
    if (!(await waitLive())) throw new Error('server did not come up');
    eq(await c.exited, 0, 'exit code');
    if (fs.existsSync(SOCK)) throw new Error('socket left behind');
  });

  for (const c of children) if (c.exitCode === null) c.kill();
  killOurs();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} FAILED` : 'all PASS');
  process.exit(failed ? 1 : 0);
})();

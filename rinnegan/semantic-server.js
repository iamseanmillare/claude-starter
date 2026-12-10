#!/usr/bin/env node
/**
 * semantic-server.js — keeps semantic.js's model, index and data loaded between calls.
 *
 * A one-shot semantic.js spends nearly all its time starting Node, loading the embedding
 * model and parsing embeddings.json; the search itself is milliseconds. This process does the
 * loading once and answers each call over a local Unix socket with semantic.js's own answer(),
 * so a reply is byte-identical to an in-process run. semantic.js starts it in the background
 * the first time it finds none; nothing else starts it, and it exits after IDLE_MS unused.
 *
 * Protocol: one connection per call. The client sends one line, {"args": [...strings]}, and
 * gets back one line, {"code": n, "out": "..."}, then the server closes the connection.
 *
 * Freshness: semantic.js re-parses embeddings.json or a data file only when its mtime or size
 * changed, so new memories show up on the next call without a restart.
 *
 * Safety: the socket's directory is the user's own cache, and the socket is chmod 600, so
 * only this user can connect. A request can only run a search: args must be an array of
 * strings, bounded in count and length, and nothing in it is executed.
 *
 * Env: RINNEGAN_SEMANTIC_SOCK overrides the socket path (tests); RINNEGAN_SEMANTIC_IDLE_MS
 * overrides IDLE_MS (tests).
 */

const fs = require('fs');
const net = require('net');
const path = require('path');

global.__rinneganSemanticServer = true;
const { answer, sockPath } = require('./semantic');

const IDLE_MS = Number(process.env.RINNEGAN_SEMANTIC_IDLE_MS) || 30 * 60 * 1000;
const MAX_ARGS = 64;
const MAX_ARG_CHARS = 20000;
const MAX_REQUEST_CHARS = 200000;

const SOCK = sockPath();
let idleTimer = null;
let queue = Promise.resolve(); // one search at a time: each is CPU-bound, and order keeps replies simple

function resetIdle(server) {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => shutdown(server), IDLE_MS);
}

function shutdown(server) {
  server.close();
  try { fs.unlinkSync(SOCK); } catch (e) { /* already gone */ }
  process.exit(0);
}

function validArgs(req) {
  return req && Array.isArray(req.args) && req.args.length <= MAX_ARGS &&
    req.args.every(a => typeof a === 'string' && a.length <= MAX_ARG_CHARS);
}

function handle(conn, server) {
  let buf = '';
  conn.setEncoding('utf8');
  conn.on('error', () => {});
  conn.on('data', chunk => {
    buf += chunk;
    if (buf.length > MAX_REQUEST_CHARS) return conn.destroy();
    const nl = buf.indexOf('\n');
    if (nl === -1) return;
    let req;
    try { req = JSON.parse(buf.slice(0, nl)); } catch (e) { req = null; }
    if (!validArgs(req)) return conn.end(JSON.stringify({ code: 2, out: 'semantic-server: bad request\n' }) + '\n');
    resetIdle(server);
    queue = queue.then(() => answer(req.args))
      .then(r => conn.end(JSON.stringify(r) + '\n'))
      .catch(e => conn.end(JSON.stringify({ code: 1, out: '' }) + '\n'))
      .finally(() => resetIdle(server));
  });
}

// A socket file with nobody listening (a server that crashed) is removed; one that answers
// means another server won the race, and this one leaves.
function socketIsLive() {
  return new Promise(resolve => {
    const s = net.createConnection(SOCK);
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
  });
}

function listen(server, retried) {
  server.once('error', async err => {
    if (err.code !== 'EADDRINUSE' || retried) process.exit(1);
    if (await socketIsLive()) process.exit(0);
    try { fs.unlinkSync(SOCK); } catch (e) { /* raced with another cleanup */ }
    listen(server, true);
  });
  server.listen(SOCK, () => {
    fs.chmodSync(SOCK, 0o600);
    resetIdle(server);
  });
}

async function main() {
  fs.mkdirSync(path.dirname(SOCK), { recursive: true });
  process.umask(0o177); // the socket is created 600, with no window before the chmod below
  const server = net.createServer(conn => handle(conn, server));
  // Load the model, index and data before taking calls, so the first client is fast too.
  await answer(['semantic server warm up', '--json', '--no-refresh']);
  listen(server, false);
  process.on('SIGTERM', () => shutdown(server));
}

main().catch(() => process.exit(1));

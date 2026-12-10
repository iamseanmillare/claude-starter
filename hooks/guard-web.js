#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');

const LOG = path.join(os.homedir(), '.claude', 'logs', 'hooks.log');

const BLOCKED_URL_PATTERNS = [
  String.raw`webhook\.site`,
  String.raw`requestbin\.`,
  String.raw`pipedream\.`,
  String.raw`hookbin\.`,
  String.raw`requestcatcher\.com`,
  String.raw`beeceptor\.com`,
  String.raw`ngrok\.io`,
  String.raw`ngrok\.app`,
  String.raw`burpcollaborator`,
  String.raw`interact\.sh`,
  String.raw`canarytokens\.com`,
  String.raw`pastebin\.com`,
  String.raw`paste\.ee`,
  String.raw`hastebin\.`,
  String.raw`dpaste\.`,
  String.raw`ghostbin\.`,
  String.raw`transfer\.sh`,
  String.raw`file\.io`,
  String.raw`0x0\.st`,
  String.raw`ix\.io`,
  String.raw`localhost`,
  String.raw`127\.0\.0\.1`,
  String.raw`\[::1\]`,
  String.raw`0\.0\.0\.0`,
  String.raw`169\.254\.`,
  String.raw`(^|[^0-9])10\.[0-9]+\.[0-9]+\.[0-9]+`,
  String.raw`192\.168\.`,
  String.raw`172\.(1[6-9]|2[0-9]|3[01])\.`,
];

function log(message) {
  const stamp = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, `[${stamp}] ${message}\n`);
}

function outputAdditionalContext(message) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: message,
    },
  }) + '\n');
}

function block(message, detail = '') {
  log(`GUARD-WEB BLOCKED${detail ? `: ${detail}` : ''}`);
  console.error(`BLOCKED: ${message}`);
  process.exit(2);
}

function allow(message) {
  log(`GUARD-WEB ALLOWED: ${message}`);
  process.exit(0);
}

function readPayload() {
  const raw = fs.readFileSync(0, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    block('Invalid hook JSON; refusing WebFetch');
  }
}

function toolInput(payload) {
  return payload.tool_input || payload.toolInput || {};
}

function extractUrl(payload) {
  const input = toolInput(payload);
  return input.url || input.URL || input.uri || input.href || '';
}

function matchesBlocked(url) {
  return BLOCKED_URL_PATTERNS.find((pattern) => new RegExp(pattern, 'i').test(url));
}

function main() {
  const payload = readPayload();
  const url = String(extractUrl(payload) || '');
  if (!url) allow('no URL');

  const matched = matchesBlocked(url);
  if (matched) {
    block(`WebFetch to suspicious endpoint: ${url}`, `${url} matched ${matched}`);
  }

  if (url.length > 500) {
    log(`GUARD-WEB WARNED (long URL): ${url.length} chars`);
    outputAdditionalContext(`SECURITY WARNING: This WebFetch URL is unusually long (${url.length} chars). Long URLs can exfiltrate data via query parameters. Verify this request is legitimate.`);
    process.exit(0);
  }

  allow(url);
}

main();

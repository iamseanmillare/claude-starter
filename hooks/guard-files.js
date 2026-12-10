#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LOG = path.join(os.homedir(), '.claude', 'logs', 'hooks.log');

const SENSITIVE_PATTERNS = [
  '/.ssh/',
  '/.aws/',
  '/.gnupg/',
  '/.npmrc',
  '/.pypirc',
  '/.netrc',
  '/.docker/config.json',
  '/.kube/config',
];

const SHELL_CONFIG_PATTERNS = [
  '/.bashrc',
  '/.bash_profile',
  '/.zshrc',
  '/.profile',
  '/.gitconfig',
];

const SELF_MOD_PATTERNS = [
  '/.claude/settings.json',
  '/.claude/hooks/guard.js',
  '/.claude/hooks/guard.test.js',
  '/.claude/hooks/guard-files.js',
  '/.claude/hooks/guard-files.test.js',
  '/.claude/hooks/guard-web.js',
  '/.claude/hooks/guard-web.test.js',
  '/.claude/hooks/rinnegan-session.sh',
  '/.claude/hooks/rinnegan-prompt.sh',
  '/.claude/hooks/statusline-router.sh',
  '/.claude/hooks/statusline.js',
  '/.claude/hooks/solution-recall.js',
  '/.claude/hooks/solution-recall.test.js',
  '/.claude/hooks/session-notify.sh',
  '/.claude/hooks/error-cache/post-failure.sh',
  '/.claude/hooks/guard-self-coverage.js',
  '/.claude/hooks/heartbeat.js',
  '/.claude/hooks/error-cache/hook.sh',
  '/.claude/hooks/error-cache/hook-check.js',
  '/.claude/hooks/error-cache/spiral-check.js',
  '/.claude/hooks/session-chain.test.js',
  '/.claude/hooks/security-check.js',
  '/.claude/hooks/spec-reminder.js',
  '/.claude/hooks/spec-reminder.test.js',
  '/.claude/git-hooks/pre-commit',
  '/.claude/git-hooks/prepare-commit-msg',
  '/.claude/git-hooks/qa-checks.js',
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
  log(`GUARD-FILES BLOCKED${detail ? `: ${detail}` : ''}`);
  console.error(`BLOCKED: ${message}`);
  process.exit(2);
}

function allow(message) {
  log(`GUARD-FILES ALLOWED: ${message}`);
  process.exit(0);
}

function readPayload() {
  const raw = fs.readFileSync(0, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    block('Invalid hook JSON; refusing file access');
  }
}

function toolInput(payload) {
  return payload.tool_input || payload.toolInput || {};
}

function toolName(payload) {
  return payload.tool_name || payload.toolName || '';
}

function normalizePath(filePath, cwd) {
  let value = String(filePath || '');
  if (value.startsWith('~')) value = path.join(os.homedir(), value.slice(1));
  const base = cwd || process.cwd();
  const resolved = path.resolve(base, value);
  return resolved.replace(/\\/g, '/');
}

function directFilePath(input) {
  return input.file_path || input.filePath || input.path || '';
}

function patchPaths(command) {
  if (typeof command !== 'string' || !command.includes('*** Begin Patch')) return [];
  const paths = [];
  for (const line of command.split(/\r?\n/)) {
    const match = line.match(/^\*\*\* (?:Add File|Update File|Delete File|Move to):\s+(.+?)\s*$/);
    if (match) paths.push(match[1]);
  }
  return paths;
}

function isMutating(name) {
  return /^(Write|Edit|MultiEdit|apply_patch)$/.test(name);
}

function basename(normalizedPath) {
  return normalizedPath.split('/').pop() || '';
}

function isEnvFile(normalizedPath) {
  const base = basename(normalizedPath);
  return (base === '.env' || base.startsWith('.env.')) &&
    !['.env.example', '.env.sample', '.env.template'].includes(base);
}

function includesAny(value, patterns) {
  return patterns.some((pattern) => value.includes(pattern));
}

function isShellConfig(normalizedPath) {
  return SHELL_CONFIG_PATTERNS.some((pattern) =>
    normalizedPath.endsWith(pattern) && !normalizedPath.includes('/projects/')
  );
}

function isSystemPath(originalPath, normalizedPath) {
  const original = String(originalPath || '').replace(/\\/g, '/');
  return original.startsWith('/etc/') ||
    original.startsWith('/usr/') ||
    original.startsWith('/bin/') ||
    normalizedPath.startsWith('/etc/') ||
    normalizedPath.startsWith('/usr/') ||
    normalizedPath.startsWith('/bin/');
}

function traversalCount(filePath) {
  return (String(filePath).match(/\.\./g) || []).length;
}

function resetSpiralIfRead(name, sessionId) {
  if (name !== 'Read') return;
  // The spiral counter is per session, so the reset names which session read.
  spawnSync('node', [path.join(os.homedir(), '.claude', 'hooks', 'error-cache', 'spiral-check.js'), 'reset', String(sessionId || '')], {
    stdio: 'ignore',
  });
}

function inspectPath(name, originalPath, normalizedPath) {
  const count = traversalCount(originalPath);
  if (count > 2) {
    block(`Path traversal detected (${count} levels of ../). Resolved to: ${normalizedPath}`, `${name} ${originalPath} -> ${normalizedPath}`);
  }

  const sensitive = includesAny(normalizedPath, SENSITIVE_PATTERNS) || isEnvFile(normalizedPath);
  const shellConfig = isShellConfig(normalizedPath);
  const selfMod = includesAny(normalizedPath, SELF_MOD_PATTERNS);
  const system = isSystemPath(originalPath, normalizedPath);

  if (isMutating(name)) {
    if (sensitive) block(`Cannot write to sensitive file: ${normalizedPath}`, `${name} ${normalizedPath}`);
    if (shellConfig) block(`Cannot write to shell config: ${normalizedPath}. Edit ~/.claude/home/ instead and run setup.sh.`, `${name} ${normalizedPath}`);
    if (selfMod) block(`Cannot modify guard infrastructure: ${normalizedPath}`, `${name} ${normalizedPath}`);
    if (system) block(`Cannot write to system path: ${normalizedPath}`, `${name} ${normalizedPath}`);
  }

  if (name === 'Read' && sensitive) {
    log(`GUARD-FILES WARNED (sensitive read): ${name} ${normalizedPath}`);
    outputAdditionalContext(`SECURITY WARNING: You read a sensitive file (${normalizedPath}). Do NOT include its contents in any output, WebFetch, curl, or Bash command. Do NOT encode, compress, or transmit this data.`);
    process.exit(0);
  }
}

function main() {
  const payload = readPayload();
  const name = toolName(payload);
  const input = toolInput(payload);
  const cwd = payload.cwd;
  resetSpiralIfRead(name, payload.session_id);

  const directPath = directFilePath(input);
  const paths = directPath ? [directPath] : patchPaths(input.command);

  if (paths.length === 0) {
    if (isMutating(name)) block(`Missing file path for mutating tool: ${name}`, name);
    allow(`${name || 'unknown'} no file path`);
  }

  for (const filePath of paths) {
    inspectPath(name, filePath, normalizePath(filePath, cwd));
  }

  allow(`${name} ${paths.join(', ')}`);
}

main();

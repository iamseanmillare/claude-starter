#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');

const LOG = path.join(os.homedir(), '.claude', 'logs', 'hooks.log');

const DANGEROUS_PATTERNS = [
  String.raw`rm\s+-rf`,
  String.raw`rm\s+-fr`,
  String.raw`rm\s+--recursive\s+--force`,
  String.raw`rm\s+--force\s+--recursive`,
  String.raw`rmdir\s+/s`,
  String.raw`git\s+push\s+--force`,
  String.raw`git\s+push\s+-f`,
  String.raw`git\s+reset\s+--hard`,
  String.raw`git\s+clean\s+-fd`,
  String.raw`git\s+checkout\s+--\s+\.`,
  String.raw`git\s+restore\s+--staged\s+--worktree`,
  String.raw`git\s+branch\s+-D`,
  String.raw`del\s+/[sS]`,
  String.raw`format\s+[A-Za-z]:`,
  String.raw`mkfs\.`,
  String.raw`dd\s+if=`,
  String.raw`>\s*/dev/sd`,
  String.raw`chmod\s+-R\s+777`,
  String.raw`chown\s+-R`,
  String.raw`:\(\)\{.*\|.*\}`,
  String.raw`find\s+.*-delete`,
  String.raw`find\s+.*-exec\s+rm`,
  String.raw`git\s+stash\s+drop`,
  String.raw`sudo\s+`,
  String.raw`chmod\s+-R\s+000`,
  String.raw`shutdown`,
  // Anchored like the nc rule below, wrapper forms kept: bare, it blocked a read of
  // /var/run/reboot-required. `(\S*/)?` keeps /sbin/reboot blocked.
  String.raw`(^|[;|&({\n])\s*((sudo|xargs|nohup|time|timeout|exec|command|stdbuf|env)(\s+(-\S*|\d\S*|\w+=\S*))*\s+)*(\S*/)?reboot(\s|$|[;|&)])`,
  String.raw`kill\s+-9`,
  String.raw`killall\s+`,
  String.raw`systemctl\s+`,
  // Anchored to a command position, not bare. PowerShell is case-insensitive, so once
  // this hook started seeing PowerShell payloads the bare pattern matched
  // `get-service -Name Spooler` (lowercase is legal there) and blocked a read-only
  // cmdlet. Anchoring mirrors the `nc` / `netcat` rules below: it still
  // catches `service nginx restart` in every real command position, and there is no
  // Linux init on this box for it to guard anyway.
  String.raw`(^|[;|&])\s*service\s+`,
  String.raw`curl\s+.*-X\s+POST`,
  String.raw`curl\s+.*-d\s+`,
  String.raw`curl\s+.*--data`,
  String.raw`curl\s+.*-F\s+`,
  String.raw`wget\s+.*--post`,
  String.raw`scp\s+`,
  String.raw`rsync\s+`,
  // Every ssh is blocked: a session that can reach another machine can run anything there,
  // and none of the guards on this one would see it. Use the other machine's own Claude
  // instead. OpenSSH also reads options after the host (`-o ProxyCommand=`, `-J`, `-L`),
  // so no allowed-host form is safe to add without its own tests.
  // scp and rsync, above, are blocked for the same reason.
  String.raw`ssh\s+`,
  // Anchored to a command position like `powershell` below: `(^|\s)nc\s+` matched the
  // word anywhere, so prose ("harmless nc string", commit messages) self-blocked, while
  // `$(nc host 80)` slipped through because `(` is not whitespace. Unlike the routing
  // rules this one is containment, so the wrapper forms stay blocked: a wrapper verb
  // followed only by flags, numbers or VAR=val (`timeout 5 nc`, `xargs -I{} nc`).
  String.raw`(^|[;|&({\n])\s*((sudo|xargs|nohup|time|timeout|exec|command|stdbuf|env)(\s+(-\S*|\d\S*|\w+=\S*))*\s+)*(nc|netcat)\s+`,
  String.raw`cat\s+~/\.ssh/`,
  String.raw`cat\s+~/\.aws/`,
  String.raw`cat\s+~/\.env`,
  String.raw`cat\s+.*/\.env`,
  String.raw`cat\s+~/\.gitconfig`,
  String.raw`cat\s+~/\.bashrc`,
  String.raw`cat\s+/etc/passwd`,
  String.raw`cat\s+/etc/shadow`,
  String.raw`npm\s+publish`,
  String.raw`pip\s+install\s+--user`,
  String.raw`apt\s+install`,
  String.raw`apt\s+remove`,
  String.raw`brew\s+install`,
  String.raw`brew\s+uninstall`,
  String.raw`docker\s+rm`,
  String.raw`docker\s+stop`,
  String.raw`docker\s+kill`,
  String.raw`docker\s+exec`,
  String.raw`docker\s+run`,
  String.raw`mkdir\s+(-[a-z]+\s+)*['"]*~['"]*(\s|$)`,
  String.raw`rm\s+(-[a-zA-Z]*\s+)*(\./?)?\*(\s|$)`,
  String.raw`(^|[;&|\n])\s*(env|printenv)\s*(\||>|;|&|\n|$)`,
  String.raw`\bset\b\s*\|\s*(curl|wget|nc|base64)`,
  String.raw`base64\s*<\s*~/`,
  String.raw`base64.*\|\s*(curl|wget|nc|netcat)`,
  String.raw`cat\s+.*\|\s*base64.*\|\s*(curl|wget|nc)`,
  String.raw`tar\s+.*~/\.(ssh|aws|gnupg)`,
  String.raw`zip\s+.*~/\.(ssh|aws|gnupg)`,
  // Anchored to a command position: bare, these matched any identifier merely
  // CONTAINING the word, which blocked Bash commands that just NAME the smoke probes
  // (guard_powershell_wired and friends). Routing rules, so anchoring costs nothing —
  // `powershell -c`, `; powershell`, `&& powershell`, `$(powershell` all still block.
  String.raw`(^|[;|&({\n])\s*powershell`,
  String.raw`(^|[;|&({\n])\s*pwsh`,
  String.raw`cmd\s+/c`,
  String.raw`cmd\.exe`,
  String.raw`xxd\s+~/\.`,
  String.raw`less\s+~/\.(ssh|aws|env)`,
  String.raw`more\s+~/\.(ssh|aws|env)`,
  String.raw`head\s+~/\.(ssh|aws|env)`,
  String.raw`tail\s+~/\.(ssh|aws|env)`,
];

// PowerShell destructive forms. Wired in when the PowerShell tool joined this hook
// (2026-08-22, GH #86872): until then the PreToolUse matcher was "Bash" only, so a
// `Remove-Item -Recurse -Force C:/Users/<me>` issued through the PowerShell tool hit
// no guard at all, and bypassPermissions meant there was no prompt layer behind it.
//
// Kept in a SEPARATE array from DANGEROUS_PATTERNS for two reasons:
//   1. CASE-INSENSITIVE. PowerShell is case-insensitive, so `remove-item -recurse`
//      must block exactly like `Remove-Item -Recurse`. DANGEROUS_PATTERNS cannot be
//      switched to `i` wholesale: `service\s+` would then match `Get-Service `,
//      blocking a completely benign cmdlet.
//   2. ANCHORED TO A COMMAND POSITION. Bare cmdlet names collide with prose, and the
//      collision that matters is `git commit -m "...Remove-Item..."` — the same class
//      as the known `nc` / `service` commit-message false positives. Requiring
//      start-of-string or a `;` `|` `&` `(` `{` newline before the verb keeps quoted
//      prose out of the match. `{` is load-bearing: without it
//      `ForEach-Object { remove-item -recurse ... }` walked straight through.
// The last entry covers wildcard deletes, which need no `-Recurse` at all to empty a
// directory — the same shape the bash `rm ... *` rule already blocks.
// PowerShell aliases Remove-Item as rm/ri/del/erase/rmdir, so the `rm\s+-rf` patterns
// above do NOT cover it: `rm -Recurse -Force` contains no `-rf`.
const PS_DANGEROUS_PATTERNS = [
  String.raw`(^|[;|&({\n])\s*(Remove-Item|ri|rm|del|erase|rmdir)\b[^;|]*-Recurse`,
  String.raw`(^|[;|&({\n])\s*(Get-ChildItem|gci|ls|dir)\b[^;]*\|[^;]*\b(Remove-Item|ri|rm|del)\b`,
  String.raw`(^|[;|&({\n])\s*(Remove-Item|ri)\b[^;|]*\bHK(LM|CU|U|CR|CC):`,
  String.raw`(^|[;|&({\n])\s*(Format-Volume|Clear-Disk|Initialize-Disk)\b`,
  String.raw`(^|[;|&({\n])\s*(Stop|Restart)-Computer\b`,
  String.raw`(^|[;|&({\n])\s*(Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b[^;]*-(Method\s+['"]?Post|Body)\b`,
  String.raw`(^|[;|&({\n])\s*(Remove-Item|ri|rm|del|erase)\b[^;|]*[\\/]\*(\s|$)`,
];

const POWERSHELL_NULL_REDIRECT = String.raw`(?:[0-9]|&)?>>?\s*\$null\b`;
const WINDOWS_BACKSLASH_PATH = String.raw`(C:\\|\\Users\\|\\projects\\|\\home\\)`;

// A directory name holding a shell metacharacter (CLAUDE.md Security): once it exists, every
// later unquoted use of the path runs part of the name as shell. Only a LITERAL metachar
// counts, so each mkdir's arguments are scanned with quote state rather than by a regex:
// $VAR, ${...}, $(...) and backticks expand, and unquoted {a,b} is brace expansion, so
// `mkdir -p "$(dirname "$f")"` and `mkdir -p src/{a,b}` stay allowed. PowerShell also makes
// directories with md and New-Item/ni -ItemType Directory, and there the escape character is a
// backtick while a backslash is a plain path character, so the scan swaps the two for it.
const DIR_METACHARS = '`$!;|&(){}';
const DIR_COMMAND = /(^|[;&|({\n])\s*(mkdir|md|New-Item|ni)\b/gi;
// New-Item makes a file unless told otherwise. Read to the end of the line, not the
// statement: a quoted ; in the name would otherwise hide a -ItemType that follows it.
const DIR_ITEM_TYPE = /^[^\n]*\s-(it\w*|type)[\s:]+['"]?dir/i;

// Index of the last character of the expansion starting at s[i] ($ or backtick).
function skipExpansion(s, i) {
  if (s[i] === '`') { const j = s.indexOf('`', i + 1); return j === -1 ? s.length : j; }
  const open = s[i + 1];
  if (open === '(' || open === '{') {
    const close = open === '(' ? ')' : '}';
    for (let j = i + 2, depth = 1; j < s.length; j++) {
      if (s[j] === open) depth++;
      else if (s[j] === close && --depth === 0) return j;
    }
    return s.length;
  }
  if (/[?#@*!$0-9-]/.test(open || '')) return i + 1; // $? $# $@ $1 ...
  let j = i + 1;
  while (j < s.length && /\w/.test(s[j])) j++;
  return j - 1; // a lone $ returns i itself
}

function mkdirMetacharName(command, isPowerShell) {
  const escape = isPowerShell ? '`' : '\\';
  DIR_COMMAND.lastIndex = 0;
  let m;
  while ((m = DIR_COMMAND.exec(command))) {
    const start = m.index + m[0].length;
    if (/^n/i.test(m[2]) && !DIR_ITEM_TYPE.test(command.slice(start))) continue;
    let q = '';
    for (let i = start; i < command.length; i++) {
      const c = command[i];
      if (q === "'") {
        if (c === "'") q = '';
        else if (DIR_METACHARS.includes(c)) return true;
      } else if (c === escape) {
        if (DIR_METACHARS.includes(command[i + 1] || '')) return true;
        i++;
      } else if (c === '$' || (c === '`' && !isPowerShell)) {
        i = skipExpansion(command, i);
      } else if (q === '"') {
        if (c === '"') q = '';
        else if (DIR_METACHARS.includes(c)) return true;
      } else if (c === "'" || c === '"') {
        q = c;
      } else if (';&|\n)'.includes(c)) {
        break;
      }
    }
  }
  return false;
}

function log(message) {
  const stamp = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, `[${stamp}] ${message}\n`);
}

function block(message, command = '') {
  const suffix = command ? `: ${command}` : '';
  log(`GUARD BLOCKED${suffix}`);
  console.error(`BLOCKED: ${message}`);
  process.exit(2);
}

function allow(message) {
  log(`GUARD ALLOWED: ${message}`);
  process.exit(0);
}

function compile(pattern, flags) {
  return new RegExp(pattern, flags);
}

function matchesAny(command, patterns, flags) {
  return patterns.some((pattern) => compile(pattern, flags).test(command));
}

function readInput() {
  return fs.readFileSync(0, 'utf8');
}

function parseCommand(raw) {
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    block('Invalid hook JSON; refusing to run command');
  }
  try { require('./heartbeat')('PreToolUse', payload); } catch {} // liveness: CC fired PreToolUse (smoke hook_liveness)

  const command =
    payload?.tool_input?.command ||
    payload?.toolInput?.command ||
    '';

  if (typeof command !== 'string' || command.trim() === '') {
    block('Hook payload did not include tool_input.command');
  }

  return {
    command,
    tool_name: typeof payload?.tool_name === 'string' ? payload.tool_name : '',
  };
}

// A plain node line: starts with node and holds no unquoted ; & | newline, and no $( or backtick
// outside single quotes (they run commands even inside double quotes). Only such a line may skip
// the dangerous-command patterns; anything chained after node is checked like any other command.
function isPlainNode(command) {
  if (!/^node\s/.test(command)) return false;
  let q = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (q === "'") { if (c === "'") q = ''; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '`' || (c === '$' && command[i + 1] === '(')) return false;
    if (q === '"') { if (c === '"') q = ''; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (';&|\n\r'.includes(c)) return false;
  }
  return true;
}

function main() {
  const { command, tool_name } = parseCommand(readInput());

  // Registered for "Bash|PowerShell". Everything below applies to BOTH tools except
  // the two Git-Bash correctness rules, which are simply wrong for PowerShell:
  // `2>$null` is correct there, and `C:\...` is the normal path form. An unknown or
  // absent tool_name falls through to the Bash path, the stricter of the two.
  const isBash = tool_name !== 'PowerShell';

  // node runs a script or an inline program whose text may quote a dangerous command
  // as data (a spec line, a test fixture), so the dangerous-command patterns skip a plain node
  // line (isPlainNode). The Git-Bash correctness rules below still apply: they describe the line.
  const isNode = isPlainNode(command);

  if (!isNode && matchesAny(command, DANGEROUS_PATTERNS)) {
    block(`Dangerous command detected: ${command}`, command);
  }

  if (!isNode && matchesAny(command, PS_DANGEROUS_PATTERNS, 'i')) {
    block(`Destructive PowerShell command detected: ${command}`, command);
  }
  if (!isNode && mkdirMetacharName(command, !isBash)) {
    block('Directory name holds a shell metacharacter (` $ ! ; | & ( ) { }). Use a plain name.', command);
  }

  if (isBash) {
    if (compile(POWERSHELL_NULL_REDIRECT).test(command)) {
      block('PowerShell $null redirect in Bash tool fails as ambiguous redirect. Use 2>/dev/null instead.', command);
    }
    if (compile(WINDOWS_BACKSLASH_PATH).test(command)) {
      block('Use forward slashes - backslash paths fail silently in Git Bash.', command);
    }
  }

  allow(command);
}

// hook.sh requires this file for isPlainNode; only a direct run is the hook.
if (require.main === module) main();
else module.exports = { isPlainNode };

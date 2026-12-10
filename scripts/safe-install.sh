#!/usr/bin/env bash
# ~/.claude/scripts/safe-install.sh
# Snapshot and validate Claude Code environment around tool installs.
# Usage: bash ~/.claude/scripts/safe-install.sh before|after|clean

set -euo pipefail

CLAUDE_DIR="$HOME/.claude"
CACHE_DIR="$CLAUDE_DIR/cache/safe-install"
DOTFILES_REPO="$HOME/.claude"

RED='\033[31m' GREEN='\033[32m' YELLOW='\033[33m'
CYAN='\033[36m' BOLD='\033[1m' DIM='\033[2m' NC='\033[0m'

header() { printf "\n${CYAN}${BOLD}=== %s ===${NC}\n" "$1"; }
ok()     { printf "${GREEN}  ✓ %s${NC}\n" "$1"; }
warn()   { printf "${YELLOW}  ⚠ %s${NC}\n" "$1"; }
fail()   { printf "${RED}  ✗ %s${NC}\n" "$1"; }
info()   { printf "${DIM}  %s${NC}\n" "$1"; }

# Snapshot file tree (excludes transient dirs)
snapshot_tree() {
  find "$CLAUDE_DIR" -maxdepth 4 \
    -not -path "*/cache/*" \
    -not -path "*/logs/*" \
    -not -path "*/projects/*" \
    -not -path "*/.git/*" \
    -not -path "*/plugins/*" \
    -not -path "*/backups/*" \
    -not -path "*/file-history/*" \
    -not -path "*/telemetry/*" \
    -not -path "*/debug/*" \
    -not -path "*/ide/*" \
    -not -name "*.jsonl" \
    -type f \
    -exec stat -c '%Y %s %n' {} + 2>/dev/null | sort -k3
}

# -------------------------------------------------------------------------
# BEFORE: take snapshot
# -------------------------------------------------------------------------
cmd_before() {
  mkdir -p "$CACHE_DIR"

  snapshot_tree > "$CACHE_DIR/tree-before.txt"
  cp "$CLAUDE_DIR/settings.json" "$CACHE_DIR/settings-before.json"
  git -C "$DOTFILES_REPO" status --porcelain > "$CACHE_DIR/git-status-before.txt" 2>/dev/null || true

  header "Snapshot Saved"
  ok "File tree: $(wc -l < "$CACHE_DIR/tree-before.txt") files"
  ok "settings.json copied"
  echo ""
  printf "  Run your install command, then run:\n"
  printf "  ${BOLD}bash ~/.claude/scripts/safe-install.sh after${NC}\n"
}

# -------------------------------------------------------------------------
# AFTER: diff + validate
# -------------------------------------------------------------------------
cmd_after() {
  if [ ! -f "$CACHE_DIR/tree-before.txt" ]; then
    fail "No snapshot found. Run 'safe-install before' first."
    exit 1
  fi

  snapshot_tree > "$CACHE_DIR/tree-after.txt"

  # --- File tree diff ---
  header "File Changes"

  node -e "
    const fs = require('fs');
    const path = require('path');
    const os = require('os');
    const cacheDir = path.join(os.homedir(), '.claude', 'cache', 'safe-install');
    const before = new Map(), after = new Map();

    fs.readFileSync(path.join(cacheDir, 'tree-before.txt'),'utf8').trim().split('\n').forEach(l => {
      const [ts, sz, ...p] = l.split(' ');
      const fp = p.join(' ');
      before.set(fp, { ts, sz });
    });
    fs.readFileSync(path.join(cacheDir, 'tree-after.txt'),'utf8').trim().split('\n').forEach(l => {
      const [ts, sz, ...p] = l.split(' ');
      const fp = p.join(' ');
      after.set(fp, { ts, sz });
    });

    const added = [], modified = [], deleted = [];
    for (const [p, v] of after) {
      if (!before.has(p)) added.push(p);
      else if (before.get(p).ts !== v.ts || before.get(p).sz !== v.sz) modified.push(p);
    }
    for (const p of before.keys()) {
      if (!after.has(p)) deleted.push(p);
    }

    const home = os.homedir().replace(/\\\\/g, '/');
    const msysHome = home.replace(/^([A-Z]):/, (_, d) => '/' + d.toLowerCase());
    const short = s => s.replace(home, '~').replace(msysHome, '~');

    if (!added.length && !modified.length && !deleted.length) {
      console.log('  (no file changes detected)');
    } else {
      added.forEach(f => console.log('\x1b[32m  + ' + short(f) + '\x1b[0m'));
      modified.forEach(f => console.log('\x1b[33m  ~ ' + short(f) + '\x1b[0m'));
      deleted.forEach(f => console.log('\x1b[31m  - ' + short(f) + '\x1b[0m'));
    }

    fs.writeFileSync(path.join(cacheDir, 'changes.json'), JSON.stringify({ added, modified, deleted }));
  "

  # --- Settings diff ---
  header "Settings Changes"

  if diff -q "$CACHE_DIR/settings-before.json" "$CLAUDE_DIR/settings.json" > /dev/null 2>&1; then
    info "(no changes)"
  else
    diff --color=always "$CACHE_DIR/settings-before.json" "$CLAUDE_DIR/settings.json" || true
  fi

  # --- Validation ---
  header "Validation"

  node -e "
    const fs = require('fs');
    const path = require('path');
    const os = require('os');
    const home = os.homedir().replace(/\\\\/g, '/');
    const short = s => s.replace(/\\\\/g, '/').replace(home, '~');

    const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
    const cacheDir = path.join(home, '.claude', 'cache', 'safe-install');
    const changes = JSON.parse(fs.readFileSync(path.join(cacheDir, 'changes.json'), 'utf8'));

    // 1. Check all hook commands point to existing scripts
    const hookCmds = [];
    function walkHooks(obj) {
      if (!obj) return;
      if (typeof obj === 'object' && obj.command) hookCmds.push(obj.command);
      if (Array.isArray(obj)) obj.forEach(walkHooks);
      else if (typeof obj === 'object') Object.values(obj).forEach(walkHooks);
    }
    walkHooks(settings.hooks);
    if (settings.statusLine && settings.statusLine.command) hookCmds.push(settings.statusLine.command);

    const referenced = new Set();
    let missingCount = 0;
    hookCmds.forEach(cmd => {
      const m = cmd.match(/bash\s+[\"']?([^\s\"']+)[\"']?/);
      if (!m) return;
      let p = m[1].replace(/\\\$HOME/g, home).replace(/^~/, home);
      p = p.replace(/\\\\/g, '/');
      referenced.add(path.resolve(p));
      if (!fs.existsSync(p)) {
        console.log('\x1b[31m  ✗ Missing hook target: ' + short(p) + '\x1b[0m');
        console.log('\x1b[2m    Referenced by: ' + cmd + '\x1b[0m');
        missingCount++;
      }
    });
    if (missingCount === 0) console.log('\x1b[32m  ✓ All hook targets exist\x1b[0m');

    // 2. Convention path check for new/modified files
    const conventionDirs = ['hooks', 'skills', 'cache', 'scripts', 'commands', 'rinnegan'];
    const conventionRoots = ['settings.json', 'CLAUDE.md', 'INDEX.md', '.gitignore'];
    const claudeDir = path.join(home, '.claude');

    // Normalize MSYS2 paths (/c/Users/...) to Windows paths (C:/Users/...)
    const normPath = (p) => {
      const m = p.match(/^\\/([a-zA-Z])\\/(.*)/);
      return m ? m[1].toUpperCase() + ':/' + m[2] : p.replace(/\\\\/g, '/');
    };

    const unconventional = [];
    [...changes.added, ...changes.modified].forEach(f => {
      const nf = normPath(f);
      const rel = path.relative(claudeDir, nf).replace(/\\\\/g, '/');
      const inConvention = conventionDirs.some(d => rel.startsWith(d + '/')) ||
                           conventionRoots.includes(rel);
      if (!inConvention) unconventional.push(rel);
    });

    if (unconventional.length) {
      unconventional.forEach(f => {
        console.log('\x1b[33m  ⚠ Outside convention: ~/.claude/' + f + '\x1b[0m');
      });
    } else if (changes.added.length || changes.modified.length) {
      console.log('\x1b[32m  ✓ All files follow convention paths\x1b[0m');
    }

    // 3. Orphaned hooks (in hooks/ but not referenced)
    const hooksDir = path.join(home, '.claude', 'hooks');
    if (fs.existsSync(hooksDir)) {
      const walk = (dir) => {
        let files = [];
        fs.readdirSync(dir).forEach(f => {
          const full = path.join(dir, f);
          if (fs.statSync(full).isDirectory()) files.push(...walk(full));
          else if (f.endsWith('.sh')) files.push(full);
        });
        return files;
      };
      const hookFiles = walk(hooksDir);
      const orphaned = hookFiles.filter(f => !referenced.has(path.resolve(f)));
      if (orphaned.length) {
        orphaned.forEach(f => {
          console.log('\x1b[33m  ⚠ Orphaned (not in settings.json): ' + short(f) + '\x1b[0m');
        });
      } else {
        console.log('\x1b[32m  ✓ No orphaned hook scripts\x1b[0m');
      }
    }
  "

  # --- Summary ---
  header "Summary"
  node -e "
    const path = require('path');
    const cacheDir = path.join(require('os').homedir(), '.claude', 'cache', 'safe-install');
    const c = JSON.parse(require('fs').readFileSync(path.join(cacheDir, 'changes.json'),'utf8'));
    console.log('  Added: ' + c.added.length + ' | Modified: ' + c.modified.length + ' | Deleted: ' + c.deleted.length);
  "

  # Cleanup
  rm -rf "$CACHE_DIR"
  info "Snapshot cleaned up."
}

# -------------------------------------------------------------------------
# CLEAN: remove leftover snapshots
# -------------------------------------------------------------------------
cmd_clean() {
  if [ -d "$CACHE_DIR" ]; then
    rm -rf "$CACHE_DIR"
    ok "Cleaned up safe-install cache"
  else
    echo "  Nothing to clean."
  fi
}

# -------------------------------------------------------------------------
# Main
# -------------------------------------------------------------------------
case "${1:-}" in
  before) cmd_before ;;
  after)  cmd_after ;;
  clean)  cmd_clean ;;
  *)
    echo "Usage: bash ~/.claude/scripts/safe-install.sh before|after|clean"
    echo ""
    echo "  before  Snapshot current state before installing"
    echo "  after   Compare, diff, and validate after installing"
    echo "  clean   Remove leftover snapshot files"
    exit 1
    ;;
esac

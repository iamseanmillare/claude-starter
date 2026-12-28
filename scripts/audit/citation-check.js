#!/usr/bin/env node
'use strict';
/**
 * citation-check.js — Module 1r: citation integrity.
 *
 * Every `<file>:<line>` in the docs is a CLAIM: "the thing I am describing lives
 * there." Nothing verified those claims, so they rotted silently — commit 3d376e3
 * added net +9 lines to hooks/session-notify.sh and changed one line of qa/hooks.md,
 * which left every anchor below the edit point pointing at the wrong code. Found by
 * hand on 2026-09-19; this module is the automated floor under that.
 *
 * DESIGN CONSTRAINT: no false positives. qa/scripts.md states the rule outright —
 * "a checker that fires on an unadjudicable row is how a check earns a permanent
 * INDEX_SKIP=1" — and this one runs on the commit path, so a nag it cannot justify
 * costs the whole INDEX guard. Every finding below is therefore decidable from the
 * cited file alone, with no judgement about what the prose meant.
 *
 * HYBRID ANCHORS. A citation may carry the code it points at, inside the same code
 * span, and then the TOKEN is authoritative and the number is a convenience:
 *
 *     `session-notify.sh:229 (rm -f "$SEEN_HASH")`
 *
 * The number stays clickable; the token is what makes breakage loud. Adding lines
 * above no longer breaks the citation — the check finds the token, sees it moved, and
 * reports the line it is on now, so the report carries its own correction. Deleting or
 * rewriting the code makes the search fail, which is the class a bare number cannot
 * catch: 2026-09-20 measured the guard edits of one commit silently falsifying five
 * citations in three other files, every one still landing on real code.
 *
 * Matching is on whitespace-normalised text, so reindenting or rewrapping a line does
 * not raise a finding. Tokens are opt-in, so a false alarm can only ever reach a
 * citation someone deliberately annotated — which is what keeps this inside the
 * no-false-positive rule the rest of the module is built to.
 *
 * Finding types:
 *   MISSING_FILE       the cited file resolves to nothing on disk
 *   AMBIGUOUS_BASENAME the bare basename matches more than one tracked file
 *   PAST_EOF           the cited line is past the end of the file
 *   BLANK_LINE         every line in the cited span is whitespace-only
 *   ANCHOR_MOVED       the token is in the file, but not at the cited line (names where)
 *   ANCHOR_GONE        the token is nowhere in the file — deleted or rewritten
 *   STALE_EXEMPTION    a CITATION_EXEMPT entry that no longer matches anything
 *   CHECK_UNAVAILABLE  the check could not run (never renders as clean)
 *
 * A citation carrying a token skips the PAST_EOF and BLANK_LINE checks: ANCHOR_MOVED
 * already says where the code is, which is strictly more useful than saying the number
 * is out of range. MISSING_FILE and AMBIGUOUS_BASENAME still apply — those are facts
 * about the file, not the line.
 *
 * TWO REJECTED CHECKS, both measured on 2026-09-20 against the drift they were
 * written for. Neither is a finding type, and neither should be revived without
 * beating these numbers:
 *
 *   "the cited line is a comment" — would have caught 6 of the 11 anchors found by
 *   hand, but several citations point at a section header ON PURPOSE
 *   (session-notify.sh:199 -> `# ── Dedup:`, statusline.js:243 -> `// ── SessionStart
 *   liveness ──`), so it flags correct work at roughly the rate it flags drift.
 *
 *   "a code token this doc line names is absent from the cited span but present
 *   elsewhere in the file" — looks located rather than heuristic, and is not: these
 *   bullets run past 2000 characters and name tokens that have nothing to do with the
 *   cited span. Measured 239 findings across 320 citations, nearly all correct prose
 *   (qa/config.md cites `collect.js:187` and the same bullet mentions
 *   `bypassPermissions`, which legitimately lives elsewhere in that file). A token is
 *   only attributable to a citation if the doc keeps them adjacent, and these docs
 *   do not.
 *
 * What survives catches the pointer that cannot resolve, not the pointer that resolves
 * to the wrong thing. The second class still needs a human — or a citation format that
 * carries its own anchor.
 *
 * Runnable on its own: `node citation-check.js` prints the report as JSON.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const HOME = process.env.HOME || process.env.USERPROFILE;
const ROOT = path.join(HOME, '.claude');

// Docs whose citations are deliberately historical. A digest records what was true
// during that session, and qa/INDEX.md makes them the owner of the past ("digests/ and
// git own the past; these files own the present"), so re-anchoring one would be a
// falsification rather than a fix. An audit report is the same: it cites the tree it read.
const SKIP_DOC_DIRS = ['rinnegan/digests/', 'rinnegan/audits/'];

// Opt a citation out WITH ITS REASON. Key: `<doc basename>|<citation as written>`.
// Same contract as ref-alignment.js's SEPARATOR_EXEMPT and session-chain.test.js's
// UNGATED_BY_DESIGN — an entry that stops matching is reported as STALE_EXEMPTION, so
// opting out costs an edit rather than an oversight.
const CITATION_EXEMPT = {
  // (empty — every citation in the tree is currently checkable)
};

// A cited path must end in one of these for `name:123` to read as a citation rather
// than as a time, a version, or a URL fragment.
// The line number is OPTIONAL here on purpose. A filename with no number is not a
// citation and is never reported, but it still owns any bare continuation to its right:
// "`lookup.js` has named its containers via `fileMap` (`:65-70`)" means lookup.js:65-70,
// and attributing that to the previous *numbered* citation on the line pins it to the
// wrong file. Measured 2026-09-20 — it was the one false positive the bare-continuation
// support produced on the real tree.
const CITE_RE = /([\w][\w./-]*\.(?:json|js|sh|md|html|ts|mjs|cjs))(?::(\d+)(?:-(\d+))?)?/g;

// These docs also cite a SECOND anchor in the same file by number alone, as a
// continuation: "gates the sweep on mtime (setup `:162-165`, skip `:171`, stamp write
// `:192`)". Those were invisible until 2026-09-20 — and they are the majority of the
// anchors that drifted in the +9 shift, so the check was blind to its own motivating
// case. Attribution is unambiguous within a line: a bare anchor belongs to the nearest
// full citation to its left. The backticks are required, which is what keeps a time or
// a ratio from matching.
const BARE_RE = /(?:`|<code>):(\d+)(?:-(\d+))?(?:\s*\(([^`<]*)\))?(?:`|<\/code>)/g;

// Verify one anchor — a line or a range, with an optional hybrid token — against a file.
// Returns a finding, or null when the anchor is sound. Never returns more than one, so a
// citation cannot be reported twice.
function checkAnchor(doc, docLine, file, sl, shownCite, a, b, token) {
  if (token) {
    const nt = norm(token);
    const at = [];
    sl.forEach((l, i) => { if (norm(l).includes(nt)) at.push(i + 1); });
    const hi = Math.min(b || a, sl.length);
    // Both messages name the token as well as the number: one doc line may carry
    // several citations into the same file, and the number alone would not say which
    // claim broke. The correction rides in `cite` so any consumer that prints a finding
    // shows it — git-hooks/qa-checks.js renders this generically and is guarded against
    // edits, so it must not need a change to stay useful.
    const shown = shownCite + ' (' + token + ')';
    if (!at.length) {
      return { status: 'ANCHOR_GONE', doc, docLine, resolved: file, token,
        cite: shown + ' -> that text is nowhere in the file' };
    }
    if (!at.some((n) => n >= a && n <= hi)) {
      return { status: 'ANCHOR_MOVED', doc, docLine, resolved: file, token,
        actuallyAt: at.slice(0, 3), cite: shown + ' -> anchor is at ' + at.slice(0, 3).join(',') };
    }
    return null;
  }
  if (a > sl.length) {
    return { status: 'PAST_EOF', doc, docLine, cite: shownCite, resolved: file, fileLines: sl.length };
  }
  const end = Math.min(b || a, sl.length);
  for (let n = a; n <= end; n++) if (sl[n - 1].trim() !== '') return null;
  return { status: 'BLANK_LINE', doc, docLine, cite: shownCite, resolved: file };
}

// --- helpers ---------------------------------------------------------------

function lines(text) {
  return text.split(/\r?\n/);
}

// Whitespace-normalised, so reindenting or rewrapping a source line is not a finding.
const norm = (s) => s.replace(/\s+/g, ' ').trim();

// A hybrid anchor's token, or null. The token must sit inside the SAME code span as the
// citation — between the number and the span's closing delimiter — so prose parentheses
// that merely follow a citation ("(`foo.js:12`) (see below)") are not mistaken for one.
// The inner match is greedy to the last ')', so a token containing parentheses
// (`block(...)`) survives intact.
function tokenAfter(line, endIdx) {
  const tick = line.indexOf('`', endIdx);
  const code = line.indexOf('</code>', endIdx);
  let term;
  if (tick !== -1 && code !== -1) term = Math.min(tick, code);
  else term = tick !== -1 ? tick : code;
  if (term === -1) return null; // not inside a code span -> number-only citation
  const m = line.slice(endIdx, term).match(/^\s*\((.*)\)\s*$/);
  if (!m) return null;
  const t = m[1].trim();
  return t.length ? t : null;
}

function tracked() {
  // git ls-files rather than a hand-kept list: depth-independent, honours .gitignore,
  // and cannot go stale the way a hardcoded discovery array does.
  const out = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8', timeout: 10000 });
  // Saved test cases hold made-up copies (a guard.js, a CLAUDE.md), which would make every bare name ambiguous.
  return out.split(/\r?\n/).filter((f) => f && !f.startsWith('rinnegan/bench/cases/'));
}

function readSafe(rel) {
  try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return null; }
}

// Resolve a cited path against the tracked file list. A citation with a `/` matches by
// path suffix; a bare basename matches by basename, and more than one hit is reported
// rather than guessed at — `CLAUDE.md:47` has three candidate files in this repo and
// picking one would invent the answer.
function buildResolver(files) {
  const byBase = new Map();
  for (const f of files) {
    const b = path.posix.basename(f);
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(f);
  }
  const exact = new Set(files);
  return function resolve(cited) {
    const c = cited.replace(/\\/g, '/');
    // An exact tracked path wins outright and is not a guess: `CLAUDE.md:47` IS the
    // repo-root CLAUDE.md, even though two nested files share the basename. Without
    // this, the three CLAUDE.md files and three INDEX.md files make every root-level
    // citation unresolvable and the check nags about correct work.
    if (exact.has(c)) return { file: c };
    if (c.includes('/')) {
      const hits = files.filter((f) => f === c || f.endsWith('/' + c));
      return hits.length === 1 ? { file: hits[0] } : (hits.length ? { ambiguous: hits } : {});
    }
    const hits = byBase.get(c) || [];
    return hits.length === 1 ? { file: hits[0] } : (hits.length ? { ambiguous: hits } : {});
  };
}

// --- the module ------------------------------------------------------------

function collectCitations() {
  const findings = [];
  const usedExemptions = new Set();
  let files;
  try {
    files = tracked();
  } catch (e) {
    // CHECK_UNAVAILABLE rather than an empty pass: 1q set the precedent that a check
    // which did not run must never render as clean.
    return {
      citationFindings: [{ status: 'CHECK_UNAVAILABLE', note: 'git ls-files failed: ' + e.message }],
      scanned: 0, citations: 0,
    };
  }

  const resolve = buildResolver(files);
  const docs = files.filter((f) =>
    (f.endsWith('.md') || f.endsWith('.html')) && !SKIP_DOC_DIRS.some((d) => f.startsWith(d)));

  const srcCache = new Map();
  const srcLines = (rel) => {
    if (!srcCache.has(rel)) {
      const t = readSafe(rel);
      srcCache.set(rel, t === null ? null : lines(t));
    }
    return srcCache.get(rel);
  };

  let citationCount = 0;
  // A bare anchor whose line names no file cannot be attributed without guessing across
  // line boundaries, so it is not checked. That is a real gap — measured 2026-09-20 at 40
  // of 112 bare anchors, mostly sub-bullets under a parent that names the file — and it
  // is reported as a COUNT rather than swallowed, because a check that quietly skips a
  // third of its subject reads exactly like a check that passed.
  let bareChecked = 0, bareUnattributed = 0;

  for (const doc of docs) {
    const text = readSafe(doc);
    if (text === null) continue;
    const docLines = lines(text);
    const docBase = path.posix.basename(doc);

    for (let li = 0; li < docLines.length; li++) {
      const dl = docLines[li];
      if (!dl.includes(':')) continue;

      CITE_RE.lastIndex = 0;
      const anchors = []; // resolved full citations, for bare-continuation attribution
      let m;
      while ((m = CITE_RE.exec(dl)) !== null) {
        // Skip a URL: `https://host/x.js:12` is not a repo citation.
        const before = dl.slice(Math.max(0, m.index - 8), m.index);
        if (/https?:\/\/[^\s]*$/.test(before) || before.endsWith('//')) continue;

        const raw = m[0];
        const cited = m[1];
        const numbered = m[2] !== undefined;
        const a = numbered ? parseInt(m[2], 10) : null;
        const b = m[3] ? parseInt(m[3], 10) : null;

        const key = docBase + '|' + raw;
        if (numbered && CITATION_EXEMPT[key]) { usedExemptions.add(key); continue; }

        const r = resolve(cited);
        // An unnumbered mention is not a claim about a line, so it is never reported —
        // it only exists to own a bare continuation. An unresolvable one is recorded
        // with no file so a following bare number attaches to nothing rather than to
        // some file further left.
        if (r.ambiguous || !r.file) {
          if (!numbered) { anchors.push({ index: m.index, file: null }); continue; }
          findings.push(r.ambiguous
            ? { status: 'AMBIGUOUS_BASENAME', doc, docLine: li + 1, cite: raw, matches: r.ambiguous }
            : { status: 'MISSING_FILE', doc, docLine: li + 1, cite: raw });
          citationCount++;
          continue;
        }
        const sl = srcLines(r.file);
        if (sl === null) {
          if (!numbered) { anchors.push({ index: m.index, file: null }); continue; }
          findings.push({ status: 'MISSING_FILE', doc, docLine: li + 1, cite: raw, resolved: r.file });
          citationCount++;
          continue;
        }
        anchors.push({ index: m.index, file: r.file, sl });
        if (!numbered) continue;
        citationCount++;
        const f = checkAnchor(doc, li + 1, r.file, sl, raw, a, b, tokenAfter(dl, m.index + raw.length));
        if (f) findings.push(f);
      }

      // Bare continuations (`:171`, `<code>:243-246</code>`). Which file they belong to is
      // never certain — prose routinely names a second file between the citation and its
      // continuation ("`lint.js:409` ... verbatim in `CLAUDE.md`) and `:414`"), so the
      // nearest mention to the left is a guess, and a guess is how a checker earns a
      // permanent INDEX_SKIP=1. So it does not guess: a bare anchor is reported ONLY when
      // NO file named anywhere on that line makes it resolve. The nearest-left owner is
      // used for the message, never for the verdict.
      {
        BARE_RE.lastIndex = 0;
        let bm;
        while ((bm = BARE_RE.exec(dl)) !== null) {
          let owner = null;
          for (const an of anchors) if (an.index < bm.index && an.file) owner = an;
          if (!owner) { bareUnattributed++; continue; } // counted, never guessed at
          bareChecked++;
          citationCount++;
          const a2 = parseInt(bm[1], 10);
          const b2 = bm[2] ? parseInt(bm[2], 10) : null;
          const tok = bm[3] ? bm[3].trim() : null;
          const shown = path.posix.basename(owner.file) + ':' + bm[1] + (bm[2] ? '-' + bm[2] : '');
          const candidates = [...new Set(anchors.filter((x) => x.file).map((x) => x.file))];
          let sound = false;
          for (const c of candidates) {
            if (!checkAnchor(doc, li + 1, c, srcLines(c), shown, a2, b2, tok)) { sound = true; break; }
          }
          if (sound) continue;
          findings.push(checkAnchor(doc, li + 1, owner.file, owner.sl, shown, a2, b2, tok));
        }
      }
    }
  }

  for (const key of Object.keys(CITATION_EXEMPT)) {
    if (!usedExemptions.has(key)) {
      findings.push({ status: 'STALE_EXEMPTION', cite: key, reason: CITATION_EXEMPT[key] });
    }
  }

  return { citationFindings: findings, scanned: docs.length, citations: citationCount,
           bareChecked, bareUnattributed };
}

module.exports = { collectCitations };

if (require.main === module) {
  console.log(JSON.stringify(collectCitations(), null, 2));
}

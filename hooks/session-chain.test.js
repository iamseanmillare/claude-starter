#!/usr/bin/env node
/**
 * session-chain.test.js — the sentinel contract
 *
 * A per-script suite (build-index.test.js) proves that ONE step
 * asserts on its own output. This one guards the mechanism they all hang off, so a new
 * step added next month inherits the contract instead of quietly opting out of it.
 *
 * The mechanism: rinnegan-session.sh runs each step as `node x.js ... && touch x.stamp`,
 * statusline.js counts the stamps against expected.txt, and prints "Systems OK N/N". Every
 * silent failure this repo has found in that chain was the same shape — a stamp that could
 * only ever be touched, so the green count proved nothing:
 *   - build-graph-data.js was unwired until 2026-08-29; the graph tab served data baked in
 *     four months earlier. It rendered, so it never looked broken.
 *   - digest.js had no `&& touch` at all, so nothing had ever verified it ran.
 *   - rinnegan-prompt.sh touched reactive + correction-detect unconditionally. Measured
 *     2026-09-04 with prompt-dispatch.js moved aside: still "Systems OK 15/15".
 *
 * These tests read the hook SOURCE rather than running it, because the failure being
 * guarded is structural — a touch that is not gated on anything cannot be caught by
 * running a chain in which everything happens to work.
 */
const fs = require('fs');
const path = require('path');

const HOOKS = __dirname;
const SESSION_SH = path.join(HOOKS, 'rinnegan-session.sh');
const PROMPT_SH = path.join(HOOKS, 'rinnegan-prompt.sh');
const STATUSLINE = path.join(HOOKS, 'statusline.js');

const session = fs.readFileSync(SESSION_SH, 'utf8');
const prompt = fs.readFileSync(PROMPT_SH, 'utf8');

let failed = false;
function check(name, fn) {
  try {
    fn();
    console.log('PASS ' + name);
  } catch (e) {
    failed = true;
    console.log('FAIL ' + name + '\n     ' + e.message);
  }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(what + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
}

// Stamps that are deliberately touched without gating, each with the reason it is exempt.
// Adding a name here is the explicit, reviewable way to opt a step out of the contract —
// the point is that opting out requires an edit to this list, not merely forgetting a gate.
const UNGATED_BY_DESIGN = {};

/**
 * Find stamp touches that nothing gates.
 *
 * A stamp is gated two ways, and BOTH must be recognised or this test flags correct code:
 *   - `node step.js ... && touch x.stamp`  — same line, joined by &&
 *   - `if node step.js ...; then touch x.stamp; fi` — inside a conditional block
 *
 * Matching the line alone cannot tell the second form from an unconditional touch, since
 * both read as leading whitespace followed by `touch`. That is not hypothetical: the first
 * cut of this file checked the two hooks with two different rules, passed SessionStart and
 * failed the prompt hook, and then — once analytics.js moved into an `if` block — failed
 * SessionStart too, on a line that had just been made *more* correct. Track block depth,
 * and share one implementation so the two hooks cannot drift apart again.
 */
function ungatedStamps(src, label, exempt) {
  const lines = src.split('\n');
  const out = [];
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*#/.test(l)) continue;
    if (/^\s*if\s/.test(l) && !/;\s*fi\s*$/.test(l)) depth++;  // a one-line if closes itself
    if (/^\s*fi\b/.test(l)) depth--;
    if (!/touch\s+"\$SENTINEL_DIR\/[a-z-]+\.stamp"/.test(l)) continue;
    if (/&&\s*touch\s+"\$SENTINEL_DIR/.test(l)) continue;  // gated on the same line
    if (depth > 0) continue;                                // gated by an enclosing block
    for (const raw of l.match(/\$SENTINEL_DIR\/([a-z-]+)\.stamp/g) || []) {
      const name = raw.replace('$SENTINEL_DIR/', '').replace('.stamp', '');
      if (!(exempt && exempt[name])) out.push(name + ' (' + label + ':' + (i + 1) + ')');
    }
  }
  return out;
}

check('every SessionStart stamp is gated on its step exiting 0', () => {
  const ungated = ungatedStamps(session, 'rinnegan-session.sh', UNGATED_BY_DESIGN);
  eq(ungated.length, 0, 'ungated stamps — add a gate, or an entry in UNGATED_BY_DESIGN with the reason: ' + ungated.join(', '));
});

check('the prompt hook gates its stamps on the dispatcher, not on reaching the line', () => {
  // The regression this guards: `node prompt-dispatch.js 2>/dev/null` on one line and a
  // bare `touch reactive.stamp correction-detect.stamp` on the next.
  //
  // "Starts with touch" is a claim about text; "is inside a conditional" is a claim about
  // structure. Same block-aware walk the SessionStart check uses, deliberately shared.
  const ungated = ungatedStamps(prompt, 'rinnegan-prompt.sh', null);
  eq(ungated.length, 0, 'stamps touched at the top level, outside any conditional: ' + ungated.join(', '));
  if (!/if\s+printf[\s\S]{0,200}prompt-dispatch\.js/.test(prompt)) {
    throw new Error('the dispatcher call is not inside a conditional, so its exit code is not being read');
  }
});

check('the prompt hook REMOVES its stamps on failure, not merely skips the touch', () => {
  // Skipping is not enough: rinnegan-session.sh's reactive health check already touched it from its
  // synthetic probe, so a skipped touch leaves that stale passing value in place.
  if (!/rm\s+-f\s+"\$SENTINEL_DIR\/reactive\.stamp"/.test(prompt)) {
    throw new Error('no rm on the failure branch — a SessionStart-era stamp would survive a broken dispatcher');
  }
});

check('expected.txt is derived from the source, never hardcoded', () => {
  // A hardcoded target drifts the moment a step is added, and drifts silently in the
  // safe-looking direction: too low a target reads as OK forever.
  if (!/EXPECTED=\$\(grep\s+-cE/.test(session)) {
    throw new Error('expected.txt is not self-derived from the touch lines in this script');
  }
});

check('every gated stamp names a step that exists on disk', () => {
  const missing = [];
  const re = /node\s+"\$RINNEGAN_DIR\/([a-z0-9-]+\.js)"/g;
  let m;
  while ((m = re.exec(session))) {
    const f = path.join(HOOKS, '..', 'rinnegan', m[1]);
    if (!fs.existsSync(f)) missing.push(m[1]);
  }
  eq(missing.length, 0, 'SessionStart invokes scripts that do not exist: ' + missing.join(', '));
});

check('statusline reads the stamp count rather than assuming health', () => {
  const sl = fs.readFileSync(STATUSLINE, 'utf8');
  if (!/expected\.txt/.test(sl)) throw new Error('statusline.js does not read expected.txt');
  if (!/stampCount\s*>=\s*expected/.test(sl)) throw new Error('statusline.js does not compare the stamp count to the expected count');
});

check('the documented ungated stamps are all still real', () => {
  // Keeps the exemption list honest: an entry for a stamp that no longer exists would
  // silently widen the exemption if that name were ever reused.
  const present = (session.match(/\$SENTINEL_DIR\/([a-z-]+)\.stamp/g) || [])
    .map((s) => s.replace('$SENTINEL_DIR/', '').replace('.stamp', ''));
  const stale = Object.keys(UNGATED_BY_DESIGN).filter((k) => present.indexOf(k) < 0);
  eq(stale.length, 0, 'UNGATED_BY_DESIGN names stamps that no longer exist: ' + stale.join(', '));
});

console.log(failed ? '\nFAILED' : '\nAll session-chain tests passed');
process.exit(failed ? 1 : 0);

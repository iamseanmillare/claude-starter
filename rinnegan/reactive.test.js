#!/usr/bin/env node
/**
 * reactive.test.js — the recall + write contract for reactive.js
 *
 * Why this one matters most of the untested three. `reactive.js` runs on EVERY prompt via
 * rinnegan-prompt.sh, and it is not read-only: surfacing an entry increments `_hits` and stamps
 * `_last_hit` in the live data files. So a bug here does not just return the wrong recall, it
 * silently rewrites the brain, and the memory review reads those counts. Nothing tested any of
 * that before 2026-09-05.
 *
 * The suite deliberately covers the WRITE side as heavily as the read side, and pins two
 * things a refactor could silently break:
 *   - the `_hits` write names each file's container (`CONTAINERS` in reactive.js), so a stray
 *     top-level key added before the real container can neither redirect nor drop the write.
 *   - the no-recall path must not touch the data files at all.
 *
 * Semantic fallback is disabled (RINNEGAN_SEMANTIC_RECALL=0) so these stay deterministic and
 * never pay the model-load cost; the semantic path is measured by the rinnegan/bench harness.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RINNEGAN = __dirname;
const SANDBOX = path.join(os.tmpdir(), 'reactive-test-' + process.pid);
const RD = path.join(SANDBOX, '.claude', 'rinnegan');
const CD = path.join(SANDBOX, '.claude', 'cache', 'rinnegan');
const SID = 'test-session';

// A multi-word trigger of 2+ words is required: reactive.js's trigger loop skips any single-word trigger
// under 10 chars, so a one-word fixture would silently never match and every recall test
// would pass vacuously by returning [].
const TRIGGER = 'widget pipeline';
const PROMPT = 'how do I fix the widget pipeline this morning';

function seed(patternOverrides, references, solutions) {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(path.join(RD, 'shared'), { recursive: true });
  fs.mkdirSync(path.join(CD, 'sessions', SID), { recursive: true });
  for (const f of ['reactive.js', 'build-index.js']) {
    fs.copyFileSync(path.join(RINNEGAN, f), path.join(RD, f));
  }
  for (const f of fs.readdirSync(path.join(RINNEGAN, 'shared'))) {
    if (f.endsWith('.js')) fs.copyFileSync(path.join(RINNEGAN, 'shared', f), path.join(RD, 'shared', f));
  }

  // No `context` on any entry, so the project filter is skipped entirely (`ctx.length > 0` in `evalEntry()`)
  // and these tests measure recall/write behaviour rather than project routing.
  const patterns = Object.assign({
    p_widget: { name: 'Widget Pipeline Fix', trigger: TRIGGER, resolution: 'restart the widget worker', _hits: 4 },
  }, patternOverrides || {});
  fs.writeFileSync(path.join(RD, 'patterns.json'), JSON.stringify({ _meta: {}, patterns }, null, 2));
  fs.writeFileSync(path.join(RD, 'ontology.json'), JSON.stringify({ _meta: {}, concepts: {} }, null, 2));
  fs.writeFileSync(path.join(RD, 'references.json'), JSON.stringify({ _meta: {}, references: references || {} }, null, 2));
  fs.writeFileSync(path.join(RD, 'solutions.json'), JSON.stringify({ _meta: {}, solutions: solutions || {} }, null, 2));

  const b = spawnSync(process.execPath, [path.join(RD, 'build-index.js'), '--force'], {
    encoding: 'utf8', env: env(),
  });
  if (b.status !== 0) throw new Error('fixture build-index failed: ' + (b.stderr || '').trim());

  // Assert the fixture actually produces a matching trigger. Without this a renamed field or
  // a changed trigger rule would make every recall assertion pass by returning nothing.
  const idx = JSON.parse(fs.readFileSync(path.join(CD, 'trigger-index.json'), 'utf8'));
  if (!idx[TRIGGER]) throw new Error('fixture invalid: trigger "' + TRIGGER + '" not in the built index');
}

function env(extra) {
  return Object.assign({}, process.env, {
    USERPROFILE: SANDBOX, HOME: SANDBOX, RINNEGAN_SEMANTIC_RECALL: '0', RINNEGAN_HAIKU_CHECK: '0',
  }, extra || {});
}

// The session comes from the payload's session_id, as Claude Code sends it. Pass sid === null
// to send a payload without one.
function recall(prompt, cwd, envExtra, sid) {
  const payload = { prompt: prompt };
  if (sid !== null) payload.session_id = sid || SID;
  const r = spawnSync(process.execPath, [path.join(RD, 'reactive.js')], {
    input: JSON.stringify(payload), encoding: 'utf8', env: env(envExtra), cwd: cwd,
  });
  return { status: r.status, out: r.stdout || '', err: r.stderr || '' };
}

// The closeness gate shells out to semantic.js. A real call would load the MiniLM model, which
// this suite must never do — it runs on every push. So the sandbox gets a stub that answers with
// canned scores and records the argv it was handed, which is what pins the calling contract:
// one process, the candidate keys passed through --score-keys, and the ranking half reused.
function stubSemantic(scores, results) {
  fs.writeFileSync(path.join(CD, 'embeddings.json'), JSON.stringify({ vectors: {} })); // semanticRecall() wants the index to exist
  fs.writeFileSync(path.join(RD, 'semantic.js'), [
    'const fs = require("fs"), path = require("path");',
    'const args = process.argv.slice(2);',
    'fs.appendFileSync(path.join(__dirname, "semantic-calls.json"), JSON.stringify(args) + "\\n");',
    'const i = args.indexOf("--score-keys");',
    'const asked = i === -1 ? [] : (args[i + 1] || "").split(",").filter(Boolean);',
    'const all = ' + JSON.stringify(scores) + ';',
    'const out = { query: args[0], results: ' + JSON.stringify(results || []) + ' };',
    'if (i !== -1) { out.scores = {}; for (const k of asked) if (k in all) out.scores[k] = all[k]; }',
    'console.log(JSON.stringify(out));',
  ].join('\n'));
}
function semanticCalls() {
  try { return fs.readFileSync(path.join(RD, 'semantic-calls.json'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); }
  catch (e) { return []; }
}
const GATE = { RINNEGAN_SEMANTIC_RECALL: '1', RINNEGAN_CLOSENESS_GATE: '1' };
const NO_GATE = { RINNEGAN_SEMANTIC_RECALL: '1', RINNEGAN_CLOSENESS_GATE: '0' };

function patterns() {
  return JSON.parse(fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8')).patterns;
}

// The last line names every failed case, so a runner that keeps only the last line still says which.
const failed = [];
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed.push(name); console.log('FAIL ' + name + '\n     ' + e.message); }
}
function eq(a, b, what) {
  if (a !== b) throw new Error(what + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
}

// --- Read side -------------------------------------------------------------

check('a prompt containing a trigger surfaces that entry', () => {
  seed();
  const r = recall(PROMPT);
  eq(r.status, 0, 'exit code');
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('entry not recalled; got: ' + JSON.stringify(r.out));
  if (r.out.indexOf('[rinnegan] Recall') < 0) throw new Error('missing the header the prompt hook echoes');
});

check('the same entry does not resurface later in the same session', () => {
  seed();
  const first = recall(PROMPT);
  if (first.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('setup failed: first recall surfaced nothing');
  const second = recall(PROMPT);
  eq(second.out.trim(), '', 'second recall must be empty — surfaced-keys dedup is per session');
});

check('a prompt under 5 chars is refused before any index read', () => {
  seed();
  eq(recall('hi').out.trim(), '', 'output');
});

check('a prompt of only stop-words recalls nothing', () => {
  seed();
  eq(recall('and the but for with that this').out.trim(), '', 'output');
});

check('an unrelated prompt recalls nothing', () => {
  seed();
  eq(recall('completely unrelated sentence about gardening tomatoes').out.trim(), '', 'output');
});

// Labels come from how an entry was found, never from its final score. The project multiplier
// (x1.5 this project, x0.6 another) moves scores across bands, so an exact hit from another
// project (1.0 x 0.6) and a 3-of-4-word partial here (0.525) land in the same band while having
// been found in completely different ways.
check('labels follow how an entry was found, whatever the project multiplier does to its score', () => {
  seed({
    p_exact_here: { name: 'Exact Here', trigger: 'alpha bravo', context: ['labeltest'], resolution: 'x' },
    p_partial_here: { name: 'Partial Here', trigger: 'charlie delta echo', context: ['labeltest'], resolution: 'x' },
    p_exact_other: { name: 'Exact Other', trigger: 'foxtrot golf', context: ['otherproject'], resolution: 'x' },
    p_partial_most: { name: 'Partial Most', trigger: 'kilo lima mike november', resolution: 'x' },
  });
  // Make the sandbox itself the current project, so the multiplier actually applies.
  const here = SANDBOX.replace(/\\/g, '/').toLowerCase();
  fs.writeFileSync(path.join(RD, 'projects.json'), JSON.stringify({ projects: { labeltest: { patterns: [here] } } }));
  const r = recall('alpha bravo then charlie x delta then foxtrot golf then kilo lima mike', SANDBOX);
  const want = { 'Exact Here': '', 'Partial Here': ' (partial)', 'Exact Other': '', 'Partial Most': ' (partial)' };
  for (const [name, label] of Object.entries(want)) {
    if (r.out.indexOf('  [P] ' + name + label + ': ') < 0) {
      throw new Error('expected "' + name + label + '"; got: ' + JSON.stringify(r.out));
    }
  }
});

// Tool communities. A partial hit (2 of 3 words, 0.47) from another project falls under the floor
// at the cross-project penalty (x0.6 = 0.28), so it shows only when it teaches a tool at least two
// of this project's own live notes use. One own note is not a community, and a note teaching a
// tool outside the community stays penalised.
check('a cross-project note teaching a tool this project uses surfaces; others stay penalised', () => {
  seed({
    p_own1: { name: 'Own One', trigger: 'quebec romeo', context: ['labeltest'], tools: ['airtable', 'hubspot'], resolution: 'x' },
    p_own2: { name: 'Own Two', trigger: 'sierra tango', context: ['labeltest'], tools: ['airtable'], resolution: 'x' },
    p_shared: { name: 'Shared Airtable Lesson', trigger: 'airtable record update', context: ['otherproject'], tools: ['airtable'], teaches: ['airtable'], resolution: 'x' },
    p_single: { name: 'Hubspot Lesson', trigger: 'hubspot listing sync', context: ['otherproject'], tools: ['hubspot'], teaches: ['hubspot'], resolution: 'x' },
    p_plain: { name: 'Plain Other', trigger: 'airtable record delete', context: ['otherproject'], resolution: 'x' },
  });
  const node = JSON.parse(fs.readFileSync(path.join(CD, 'graph-index.json'), 'utf8')).p_shared;
  eq(JSON.stringify(node.teaches), '["airtable"]', 'graph index node teaches');
  const here = SANDBOX.replace(/\\/g, '/').toLowerCase();
  fs.writeFileSync(path.join(RD, 'projects.json'), JSON.stringify({ projects: { labeltest: { patterns: [here] } } }));
  const r = recall('my airtable record will not save and the hubspot listing is stale', SANDBOX);
  if (r.out.indexOf('Shared Airtable Lesson') < 0) throw new Error('community lesson did not surface; got: ' + JSON.stringify(r.out));
  if (r.out.indexOf('Hubspot Lesson') >= 0) throw new Error('a tool used by only one own note acted as a community');
  if (r.out.indexOf('Plain Other') >= 0) throw new Error('a cross-project note teaching nothing escaped the penalty');
});

// Most saved fixes were never checked, so the rare checked one is what gets a label
check('a saved fix with a proof is labelled [proven]; one without is not', () => {
  seed({}, {}, {
    s_checked: { name: 'Gadget queue stalls', trigger: ['gadget queue stalls'], fix: 'drain the gadget queue', proof: 'red-green test' },
    s_guess: { name: 'Gadget cache stale', trigger: ['gadget cache stale'], fix: 'clear the gadget cache', proof: '' },
  });
  const r = recall('the gadget queue stalls and the gadget cache stale again');
  if (r.out.indexOf('  [S] Gadget queue stalls [proven]: drain') < 0) throw new Error('proven fix not labelled; got: ' + JSON.stringify(r.out));
  if (r.out.indexOf('  [S] Gadget cache stale: clear') < 0) throw new Error('unproven fix not shown plain; got: ' + JSON.stringify(r.out));
});

// A session summary has no detail field, so before decisions were indexed its line was the headline
// alone and a "what did we decide" question got the session without the decision.
const SESSION = (takeaways) => ({ s_rollout: { name: 'Widget pipeline rollout', type: 'session', takeaways: takeaways, source: '~/.claude/rinnegan/digests/2026-06-28_s1.json' } });
check('a session summary line starts with its digest date, so the newer of two notes can be told apart', () => {
  seed({}, SESSION(['Ship on Fridays only']));
  eq(JSON.parse(fs.readFileSync(path.join(CD, 'graph-index.json'), 'utf8')).s_rollout.date, '2026-06-28', 'graph index node date');
  const r = recall('what did we decide about the widget pipeline rollout');
  if (r.out.indexOf('  [R] 2026-06-28 Widget pipeline rollout') < 0) throw new Error('got: ' + JSON.stringify(r.out));
});

check('a session summary shows up to three decisions when three share words with the prompt', () => {
  seed({}, SESSION(['Retry the widget queue', 'Ship on Fridays only', 'Deploy the widget pipeline at noon', 'Widget rollout waits for QA', 'Paint the shed blue']));
  const r = recall('what did we decide about the widget pipeline rollout retry queue');
  const line = r.out.split('\n').find((l) => l.includes('Widget pipeline rollout')) || '';
  eq(line.slice(line.indexOf(' Decided: ')), ' Decided: Retry the widget queue | Deploy the widget pipeline at noon | Widget rollout waits for QA', 'decisions shown');
});

check('a session summary shows the decisions that share the most words with the prompt', () => {
  seed({}, SESSION(['Use blue paint for the shed', 'Retry the widget worker queue twice before alerting', 'Ship on Fridays only', 'Deploy the widget pipeline at noon']));
  const node = JSON.parse(fs.readFileSync(path.join(CD, 'graph-index.json'), 'utf8')).s_rollout;
  eq(node.decisions.length, 4, 'graph index node decisions');
  const r = recall('what did we decide about the widget pipeline rollout retry queue');
  const line = r.out.split('\n').find((l) => l.includes('Widget pipeline rollout')) || '';
  eq(line.slice(line.indexOf(' Decided: ')), ' Decided: Retry the widget worker queue twice before alerting | Deploy the widget pipeline at noon', 'decisions shown');
});

check('a session summary whose decisions share no word with the prompt shows its first one', () => {
  seed({}, SESSION(['Use blue paint for the shed', 'Ship on Fridays only']));
  const r = recall('what did we decide about the widget pipeline rollout');
  const line = r.out.split('\n').find((l) => l.includes('Widget pipeline rollout')) || '';
  if (!line.endsWith(' Decided: Use blue paint for the shed')) throw new Error('got: ' + JSON.stringify(r.out));
});

// Recall follows no links, and the graph index no longer carries any. An entry named only in a
// leftover related_patterns field has to stay out, whatever the prompt matched. Before 2026-09-18
// it arrived at 0.5 and, measured on 48 known-answer questions, filled the block with entries the
// grader called useless 416 times out of 426.
check('an entry named only in a leftover link field does not surface', () => {
  seed({
    p_widget: { name: 'Widget Pipeline Fix', trigger: TRIGGER, related_patterns: ['p_friend'], resolution: 'restart the widget worker' },
    p_friend: { name: 'Friend Of Widget', trigger: 'zulu yankee whiskey', resolution: 'x' },
  });
  const node = JSON.parse(fs.readFileSync(path.join(CD, 'graph-index.json'), 'utf8')).p_widget;
  eq('links' in node, false, 'graph index node carries links');
  const r = recall(PROMPT);
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('setup failed: the trigger hit itself did not surface');
  if (r.out.indexOf('Friend Of Widget') >= 0) throw new Error('a linked entry surfaced; got: ' + JSON.stringify(r.out));
});

// Putting an entry away has to keep it out of auto-recall, or a cleanup pass cannot be undone:
// the data files are gitignored, so archiving is the only reversible alternative to deleting.
// build-index.js marks both statuses `retired`; reactive.js `evalEntry()` drops them.
for (const status of ['archived', 'resolved']) {
  check('an entry with status ' + status + ' does not surface even on an exact trigger hit', () => {
    seed({ p_widget: { name: 'Widget Pipeline Fix', trigger: TRIGGER, resolution: 'restart the widget worker', status: status } });
    const node = JSON.parse(fs.readFileSync(path.join(CD, 'graph-index.json'), 'utf8')).p_widget;
    eq(node.retired, true, 'build-index must mark the entry retired, or recall has nothing to read');
    eq(recall(PROMPT).out.trim(), '', 'output');
  });
}

// --- Closeness gate (on by default; RINNEGAN_CLOSENESS_GATE=0 turns it off) --
// A trigger phrase appearing in a prompt says nothing about whether the entry is ABOUT that
// prompt. With the gate on, every candidate is scored against the prompt by the same local
// model semantic.js uses and anything under CLOSENESS_MIN (0.35) is dropped.

const GATE_SEED = {
  p_widget: { name: 'Widget Pipeline Fix', trigger: TRIGGER, resolution: 'restart the widget worker' },
  p_offtopic: { name: 'Off Topic Entry', trigger: TRIGGER, resolution: 'unrelated to the prompt' },
};

check('RINNEGAN_CLOSENESS_GATE=0 restores pure word matching: an off-topic match surfaces again', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.05 });
  const r = recall(PROMPT, undefined, NO_GATE);
  if (r.out.indexOf('Off Topic Entry') < 0) throw new Error('the kill switch did not restore the old behaviour; got: ' + JSON.stringify(r.out));
  eq(semanticCalls().filter((a) => a.includes('--score-keys')).length, 0, 'scoring calls with the gate off');
});

check('the gate is on by default, with no environment variable set', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.05 });
  const r = recall(PROMPT, undefined, { RINNEGAN_SEMANTIC_RECALL: '1' });
  if (r.out.indexOf('Off Topic Entry') >= 0) throw new Error('the off-topic entry surfaced, so the gate did not run by default; got: ' + JSON.stringify(r.out));
});

check('with the gate on, a word match that is not about the prompt is dropped', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.05 });
  const r = recall(PROMPT, undefined, GATE);
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('the on-topic entry was dropped too; got: ' + JSON.stringify(r.out));
  if (r.out.indexOf('Off Topic Entry') >= 0) throw new Error('the off-topic entry survived the gate; got: ' + JSON.stringify(r.out));
});

check('the gate asks for every candidate in one call, and the fallback reuses it', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.05 });
  recall(PROMPT, undefined, GATE);
  const calls = semanticCalls();
  eq(calls.length, 1, 'semantic.js processes started (a second one means the gate and the fallback each paid a model load)');
  const asked = (calls[0][calls[0].indexOf('--score-keys') + 1] || '').split(',').sort();
  eq(asked.join(','), 'p_offtopic,p_widget', 'keys handed to --score-keys');
});

check('an entry with no vector yet survives the gate rather than being hidden', () => {
  seed(GATE_SEED);
  stubSemantic({ p_offtopic: 0.05 }); // p_widget saved this session, not embedded until the next session start
  const r = recall(PROMPT, undefined, GATE);
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('an unembedded entry was hidden; got: ' + JSON.stringify(r.out));
});

// The gate ranks, it does not veto. Measured on 60 real prompts (2026-09-18) it emptied 3 blocks
// outright, one of which had held a useful entry, so a block the keyword pass filled always keeps
// its closest entry however weak the field is.
check('a block is never emptied by the gate: the closest entry survives a field that all scores low', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.2, p_offtopic: 0.05 });
  const r = recall(PROMPT, undefined, GATE);
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('the closest entry was dropped with the rest; got: ' + JSON.stringify(r.out));
  if (r.out.indexOf('Off Topic Entry') >= 0) throw new Error('the weaker entry was kept too; got: ' + JSON.stringify(r.out));
});

// ...but only when nothing else filled the block. The rescue sits AFTER the meaning-based
// fallback for this reason: rescuing as soon as the gate emptied the keyword results looks
// identical and is not. Measured 2026-09-18 across 108 benchmark prompts, the early form fired on
// 20 where the fallback had already supplied entries, and put useless entries back up from 23% to
// 27%. Here every keyword match scores below the floor and the fallback returns a hit, so the
// rejected entry must stay rejected.
// A meaning match must be in the graph index to show, so the fallback entry is a real one no trigger reaches.
const FALLBACK_SEED = Object.assign({ p_fallback: { name: 'Fallback Entry', trigger: 'zebra quartz', resolution: 'found by meaning' } }, GATE_SEED);
check('the rescue stays out when the meaning-based fallback fills the block instead', () => {
  seed(FALLBACK_SEED);
  stubSemantic({ p_widget: 0.2, p_offtopic: 0.05 }, [{ key: 'p_fallback', file: 'patterns', name: 'Fallback Entry', snippet: 'found by meaning' }]);
  const r = recall(PROMPT, undefined, GATE);
  if (r.out.indexOf('Fallback Entry') < 0) throw new Error('setup failed: the fallback hit did not surface; got: ' + JSON.stringify(r.out));
  if (r.out.indexOf('Widget Pipeline Fix') >= 0) throw new Error('a gate-rejected entry was rescued even though the block was filled; got: ' + JSON.stringify(r.out));
});

check('a failing semantic.js leaves recall exactly as it was, gate or no gate', () => {
  seed(GATE_SEED);
  stubSemantic({});
  fs.writeFileSync(path.join(RD, 'semantic.js'), 'process.exit(3);');
  const r = recall(PROMPT, undefined, GATE);
  eq(r.status, 0, 'exit code');
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('recall was lost when the gate call failed; got: ' + JSON.stringify(r.out));
});

// --- Haiku check (on by default; every other case here runs with RINNEGAN_HAIKU_CHECK=0) ------
// The real check is a headless claude call this suite must never make, so RINNEGAN_HAIKU_CMD points
// at a stub that logs the notes it was handed and keeps those whose line contains a wanted name.
const HAIKU_STUB = () => path.join(SANDBOX, 'haiku-stub.js');
const HAIKU_LOG = () => path.join(SANDBOX, 'haiku-calls.txt');
function stubHaiku(keepNames, mode) {
  fs.writeFileSync(HAIKU_STUB(), [
    'const fs = require("fs");',
    'const input = fs.readFileSync(0, "utf8");',
    'fs.appendFileSync(' + JSON.stringify(HAIKU_LOG()) + ', input + "\\n---\\n");',
    'const mode = ' + JSON.stringify(mode || 'ok') + ';',
    'if (mode === "fail") process.exit(1);',
    'if (mode === "garbage") { console.log(JSON.stringify({ result: "I think N1 is fine" })); process.exit(0); }',
    'if (mode === "hang") { setInterval(() => {}, 1000); return; }',
    'const keep = [];',
    'for (const m of input.matchAll(/^\\[N(\\d+)\\] (.*)$/gm)) if (' + JSON.stringify(keepNames || []) + '.some((n) => m[2].includes(n))) keep.push("N" + m[1]);',
    'console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify({ keep }) }));',
  ].join('\n'));
}
const haikuCalls = () => { try { return fs.readFileSync(HAIKU_LOG(), 'utf8').split('\n---\n').filter((s) => s.trim()); } catch (e) { return []; } };
const HAIKU = () => ({ RINNEGAN_SEMANTIC_RECALL: '1', RINNEGAN_HAIKU_CHECK: '1', RINNEGAN_HAIKU_CMD: HAIKU_STUB() });

check('the Haiku check shows only the notes it keeps', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.7 }); // the gate would keep both
  stubHaiku(['Widget Pipeline Fix']);
  const r = recall(PROMPT, undefined, HAIKU());
  eq(haikuCalls().length, 1, 'haiku calls');
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('the kept note is missing; got: ' + JSON.stringify(r.out));
  if (r.out.indexOf('Off Topic Entry') >= 0) throw new Error('a note Haiku dropped was shown; got: ' + JSON.stringify(r.out));
});

check('meaning matches are handed to Haiku as candidates, in the same one semantic.js call', () => {
  seed(FALLBACK_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.7 }, [{ key: 'p_fallback', file: 'patterns', name: 'Fallback Entry', snippet: 'found by meaning' }]);
  stubHaiku(['Fallback Entry']);
  const r = recall(PROMPT, undefined, HAIKU());
  if (haikuCalls()[0].indexOf('Fallback Entry (semantic)') < 0) throw new Error('the meaning match never reached Haiku');
  if (r.out.indexOf('Fallback Entry (semantic)') < 0) throw new Error('the kept meaning match was not shown; got: ' + JSON.stringify(r.out));
  eq(semanticCalls().length, 1, 'semantic.js processes started');
});

check('a meaning match missing from the graph index is not shown, with Haiku or without', () => {
  for (const mode of [HAIKU(), GATE]) {
    seed(GATE_SEED);
    stubSemantic({ p_widget: 0.2, p_offtopic: 0.05 }, [{ key: 'p_gone', file: 'patterns', name: 'Gone Entry', snippet: 'put away' }]);
    stubHaiku(['Gone Entry', 'Widget Pipeline Fix']);
    const r = recall(PROMPT, undefined, mode);
    eq(semanticCalls().length, 1, 'semantic.js processes started');
    if (r.out.indexOf('Gone Entry') >= 0) throw new Error('shown: ' + JSON.stringify(r.out));
  }
});

check('a very long prompt, or one starting with --, reaches semantic.js as a plain short query', () => {
  for (const p of ['-- ' + PROMPT, '--json ' + PROMPT, PROMPT + ' and more'.repeat(4000)]) {
    seed(GATE_SEED);
    stubSemantic({ p_widget: 0.7, p_offtopic: 0.7 });
    recall(p, undefined, GATE);
    const q = (semanticCalls()[0] || [])[0] || '';
    if (q.startsWith('-') || q.length > 8000 || q.indexOf('widget pipeline') < 0) throw new Error('query was ' + JSON.stringify(q.slice(0, 60)) + ', ' + q.length + ' chars');
  }
});

// semantic.js adds the session summaries one decision matches only when asked; without the flag
// a summary whose whole-text vector ranks low never becomes a candidate.
check('the meaning search is asked for the decision slots', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.7 });
  stubHaiku(['Widget Pipeline Fix']);
  recall(PROMPT, undefined, HAIKU());
  const args = semanticCalls()[0] || [];
  const i = args.indexOf('--decision-slots');
  if (i < 0) throw new Error('no --decision-slots in ' + JSON.stringify(args));
  eq(args[i + 1], '2', 'decision slots');
});

check('Haiku keeping nothing shows nothing: no rescue of a dropped note', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.7 });
  stubHaiku([]);
  eq(recall(PROMPT, undefined, HAIKU()).out.trim(), '', 'output');
});

for (const mode of ['fail', 'garbage']) {
  check('a Haiku call that ' + (mode === 'fail' ? 'exits non-zero' : 'returns no JSON') + ' falls back to the closeness gate', () => {
    seed(GATE_SEED);
    stubSemantic({ p_widget: 0.7, p_offtopic: 0.05 });
    stubHaiku(['Off Topic Entry'], mode);
    const r = recall(PROMPT, undefined, HAIKU());
    eq(r.status, 0, 'exit code');
    if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('recall was lost; got: ' + JSON.stringify(r.out));
    if (r.out.indexOf('Off Topic Entry') >= 0) throw new Error('the gate did not run after the failed check; got: ' + JSON.stringify(r.out));
    eq(semanticCalls().length, 1, 'semantic.js processes started (the gate must reuse the check\'s call)');
  });
}

// A Haiku call that never answers must be cut off at HAIKU_TIMEOUT_MS and fall back to the gate.
// Waits out the real timeout (it is a constant, not a setting). The outer cap turns a missing
// timeout into a FAIL instead of a suite that never ends.
check('a Haiku call that never answers is cut off and falls back to the closeness gate', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.05 });
  stubHaiku(['Off Topic Entry'], 'hang');
  const limit = Number((fs.readFileSync(path.join(RINNEGAN, 'reactive.js'), 'utf8').match(/var HAIKU_TIMEOUT_MS = (\d+);/) || [])[1]);
  if (!limit) throw new Error('HAIKU_TIMEOUT_MS not found in reactive.js');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(RD, 'reactive.js')], {
    input: JSON.stringify({ prompt: PROMPT, session_id: SID }), encoding: 'utf8', env: env(HAIKU()), timeout: limit * 3,
  });
  const took = Date.now() - t0;
  eq(haikuCalls().length, 1, 'haiku calls (the hanging stub must have been reached)');
  if (r.error || r.signal) throw new Error('recall itself hung past ' + (limit * 3) + ' ms');
  eq(r.status, 0, 'exit code');
  if (took < limit) throw new Error('returned in ' + took + ' ms, before the timeout: the hang path was not taken');
  if ((r.stdout || '').indexOf('Widget Pipeline Fix') < 0) throw new Error('recall was lost; got: ' + JSON.stringify(r.stdout));
  if ((r.stdout || '').indexOf('Off Topic Entry') >= 0) throw new Error('the gate did not run after the timeout; got: ' + JSON.stringify(r.stdout));
});

check('RINNEGAN_HAIKU_CHECK=0 and a --probe run never call Haiku', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.05 });
  stubHaiku(['Widget Pipeline Fix']);
  recall(PROMPT, undefined, Object.assign(HAIKU(), { RINNEGAN_HAIKU_CHECK: '0' }));
  spawnSync(process.execPath, [path.join(RD, 'reactive.js'), '--probe'], {
    input: JSON.stringify({ prompt: PROMPT, session_id: SID }), encoding: 'utf8', env: env(HAIKU()),
  });
  eq(haikuCalls().length, 0, 'haiku calls');
});

check('run.last reports who picked the block and the keys shown, for the journal', () => {
  seed(GATE_SEED);
  stubSemantic({ p_widget: 0.7, p_offtopic: 0.7 });
  stubHaiku(['Widget Pipeline Fix']);
  const r = spawnSync(process.execPath, ['-e',
    'const run = require(' + JSON.stringify(path.join(RD, 'reactive.js')) + '); run(' + JSON.stringify(PROMPT) + ', ' +
    JSON.stringify(path.join(CD, 'sessions', SID)) + '); console.log(JSON.stringify(run.last));'], { encoding: 'utf8', env: env(HAIKU()) });
  const last = JSON.parse(r.stdout.trim().split('\n').pop());
  eq(last.by, 'haiku', 'by');
  eq(JSON.stringify(last.shown), '["p_widget"]', 'shown');
});

check('run.last says "none" when no candidate reached any picker, so the journal does not count it as a gate fallback', () => {
  seed(GATE_SEED);
  stubSemantic({});
  stubHaiku(['Widget Pipeline Fix']);
  const r = spawnSync(process.execPath, ['-e',
    'const run = require(' + JSON.stringify(path.join(RD, 'reactive.js')) + '); run("zebra quantum marmalade orchestra", ' +
    JSON.stringify(path.join(CD, 'sessions', SID)) + '); console.log(JSON.stringify(run.last));'], { encoding: 'utf8', env: env(HAIKU()) });
  const last = JSON.parse(r.stdout.trim().split('\n').pop());
  eq(last.by, 'none', 'by');
  eq(JSON.stringify(last.shown), '[]', 'shown');
  eq(haikuCalls().length, 0, 'haiku calls');
});

// --- Write side: the half that silently rewrites the brain -----------------

check('surfacing increments _hits by exactly one', () => {
  seed();
  eq(patterns().p_widget._hits, 4, 'fixture starting hits');
  recall(PROMPT);
  eq(patterns().p_widget._hits, 5, '_hits after one recall');
});

check('surfacing stamps _last_hit with today', () => {
  seed();
  recall(PROMPT);
  const today = new Date().toISOString().slice(0, 10);
  eq(patterns().p_widget._last_hit, today, '_last_hit');
});

check('a no-recall prompt leaves the data file byte-identical', () => {
  seed();
  const p = path.join(RD, 'patterns.json');
  const before = fs.readFileSync(p);
  recall('completely unrelated sentence about gardening tomatoes');
  if (Buffer.compare(fs.readFileSync(p), before) !== 0) throw new Error('data file was rewritten on a prompt that recalled nothing');
});

check('a recall does not disturb entries it did not surface', () => {
  seed({ p_other: { name: 'Unrelated Thing', trigger: 'quantum harmonics', resolution: 'x', _hits: 9, _last_hit: '2026-01-01' } });
  recall(PROMPT);
  const after = patterns();
  eq(after.p_other._hits, 9, 'untouched entry _hits');
  eq(after.p_other._last_hit, '2026-01-01', 'untouched entry _last_hit');
});

check('the write survives a round-trip: the file is still valid JSON with _meta intact', () => {
  seed();
  recall(PROMPT);
  const raw = JSON.parse(fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8'));
  if (!raw._meta) throw new Error('_meta was dropped by the hit-increment write');
  if (!raw.patterns) throw new Error('the patterns container was dropped');
});

// The indexes never read _hits, so the hit write must not make them look stale. The fingerprint
// is size+mtime of the data files, so without a re-stamp every prompt after a recall rebuilds
// both indexes for nothing.
check('a hit-only write does not make the next prompt rebuild the indexes', () => {
  seed();
  recall(PROMPT);
  const idx = path.join(CD, 'trigger-index.json');
  const before = fs.statSync(idx).mtimeMs;
  recall('the widget pipeline broke again after lunch');
  eq(fs.statSync(idx).mtimeMs, before, 'trigger-index.json mtime (a change means it was rebuilt)');
});

// --- A stray top-level key (the `CONTAINERS` map in reactive.js) --------------
// The _hits write names each file's container. Taking the first non-_meta key instead breaks on
// the "stranded orphan" shape rinnegan/CLAUDE.md warns about: a stray top-level key inserted
// before the container would silently eat every _hits write.
check('a stray top-level key before the container does not silently eat the hit write', () => {
  seed();
  const p = path.join(RD, 'patterns.json');
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  const rebuilt = { _meta: d._meta, stranded_orphan: { note: 'written at the wrong level' }, patterns: d.patterns };
  fs.writeFileSync(p, JSON.stringify(rebuilt, null, 2));

  recall(PROMPT);
  const after = JSON.parse(fs.readFileSync(p, 'utf8'));
  eq(after.patterns.p_widget._hits, 5, '_hits on the real entry (a fail here means the write landed in the orphan)');
  if (after.stranded_orphan && after.stranded_orphan._hits !== undefined) {
    throw new Error('the hit was written into the stranded top-level key instead of the container');
  }
});

// --- --probe: the SessionStart health check and smoke.js run recall with a fake prompt. Without
// this mode that fake prompt ran inside the real session: its matches were logged as already
// shown, so they stayed hidden from every real prompt that session, and each gained a false hit.
function probe(prompt) {
  const r = spawnSync(process.execPath, [path.join(RD, 'reactive.js'), '--probe'], {
    input: JSON.stringify({ prompt: prompt, session_id: SID }), encoding: 'utf8', env: env(),
  });
  return { status: r.status, out: r.stdout || '', err: r.stderr || '' };
}
const SURFACED = () => path.join(CD, 'sessions', SID, 'surfaced-keys.txt');

check('a --probe run still recalls, so it still proves the path works', () => {
  seed();
  const r = probe(PROMPT);
  eq(r.status, 0, 'exit code');
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('probe recalled nothing; got: ' + JSON.stringify(r.out));
});

check('a --probe run writes no surfaced keys and leaves the data file byte-identical', () => {
  seed();
  const p = path.join(RD, 'patterns.json');
  const before = fs.readFileSync(p);
  probe(PROMPT);
  if (fs.existsSync(SURFACED())) throw new Error('probe wrote the session surfaced-keys file');
  if (Buffer.compare(fs.readFileSync(p), before) !== 0) throw new Error('probe rewrote patterns.json (a false hit)');
});

check('an entry a probe matched still surfaces on the first real prompt', () => {
  seed();
  probe(PROMPT);
  const real = recall(PROMPT);
  if (real.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('the probe hid the entry from the real session');
});

// --- Session identity. One shared session-id.txt served every open window, so a payload
// without its own id filed its shown entries under whichever window started last.
check("a payload with no session_id never borrows another window's session folder", () => {
  seed();
  const other = path.join(CD, 'sessions', 'other-window');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(CD, 'session-id.txt'), 'other-window');
  const r = recall(PROMPT, undefined, undefined, null);
  eq(r.status, 0, 'exit code');
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('recall must still run without a session id');
  if (fs.existsSync(path.join(other, 'surfaced-keys.txt'))) throw new Error("shown entries were filed under another window's session");
});

check('the payload session_id picks the session folder', () => {
  seed();
  recall(PROMPT);
  if (!fs.existsSync(SURFACED())) throw new Error('no surfaced-keys file under sessions/' + SID);
});

// --- Fail-soft. This runs on every prompt, so a broken cache must degrade, never throw.
check('a corrupt trigger index degrades to silence rather than crashing the prompt', () => {
  seed();
  fs.writeFileSync(path.join(CD, 'trigger-index.json'), '{"broken":');
  const r = recall(PROMPT);
  eq(r.status, 0, 'exit code — a nonzero here would surface as a hook error on every prompt');
});

check('a missing graph index degrades to silence rather than crashing the prompt', () => {
  seed();
  fs.rmSync(path.join(CD, 'graph-index.json'));
  const r = recall(PROMPT);
  eq(r.status, 0, 'exit code');
});

// The fingerprint covers the data files, not the indexes, so a damaged or deleted index with
// unchanged data passes the stale check. Without a rebuild on read failure, recall stays empty
// with the stamp green until the next SessionStart rebuilds it.
check('a deleted trigger index is rebuilt and the same prompt still recalls', () => {
  seed();
  fs.rmSync(path.join(CD, 'trigger-index.json'));
  const r = recall(PROMPT);
  eq(r.status, 0, 'exit code');
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('recall stayed empty; got: ' + JSON.stringify(r.out));
});

check('a corrupt graph index is rebuilt and the same prompt still recalls', () => {
  seed();
  const g = path.join(CD, 'graph-index.json');
  fs.writeFileSync(g, fs.readFileSync(g, 'utf8').slice(0, 10));
  let parsed = true; try { JSON.parse(fs.readFileSync(g, 'utf8')); } catch (e) { parsed = false; }
  if (parsed) throw new Error('sabotage did not land: graph-index.json still parses');
  const r = recall(PROMPT);
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('recall stayed empty; got: ' + JSON.stringify(r.out));
});

// --- prompt-dispatch.js: which messages get recall at all ------------------

// Runs the real UserPromptSubmit handler in the sandbox and returns its stdout plus the journal
// line it wrote, so a skip is proven to skip recall and only recall.
function dispatch(prompt) {
  for (const f of ['prompt-dispatch.js', 'prompt-journal.js', 'runtime-meta.js']) {
    fs.copyFileSync(path.join(RINNEGAN, f), path.join(RD, f));
  }
  const jdir = path.join(CD, 'journal');
  fs.rmSync(jdir, { recursive: true, force: true });
  const r = spawnSync(process.execPath, [path.join(RD, 'prompt-dispatch.js')], {
    input: JSON.stringify({ prompt: prompt, session_id: SID }), encoding: 'utf8', env: env(),
  });
  const files = fs.existsSync(jdir) ? fs.readdirSync(jdir) : [];
  const line = files.length ? JSON.parse(fs.readFileSync(path.join(jdir, files[0]), 'utf8').trim().split('\n').pop()) : null;
  return { status: r.status, out: r.stdout || '', journal: line };
}

// A message that is only image placeholders carries no words of the user's, so recall could only
// match on the placeholder text itself. The fixture trigger is that placeholder, so the old code
// recalls it and this test fails on it.
const IMAGE_SEED = { p_image: { name: 'Image Placeholder Note', trigger: ['image #1'], resolution: 'unrelated' } };

check('an image-only message gets no recall but is still journaled', () => {
  seed(IMAGE_SEED);
  const r = dispatch('[Image #1] [Image #2]');
  eq(r.status, 0, 'exit code');
  eq(r.out, '', 'stdout');
  if (!r.journal) throw new Error('no journal line written');
  eq(r.journal.raw, '[Image #1] [Image #2]', 'journaled prompt');
  eq(r.journal.recall, undefined, 'journal recall field');
});

check('an image with words of the user still gets recall', () => {
  seed(IMAGE_SEED);
  const r = dispatch('[Image #1] is this widget pipeline right?');
  if (r.out.indexOf('Widget Pipeline Fix') < 0) throw new Error('recall skipped; got: ' + JSON.stringify(r.out));
  if (!r.journal || !r.journal.recall) throw new Error('journal line has no recall field');
});

// The per-session stamp is Console's recall signal: present after a prompt recall ran on, gone
// when the indexes cannot be read even after a rebuild, with the exit still 0 either way.
check('prompt-dispatch keeps this session\'s reactive.stamp when recall ran and removes it when the index is dead', () => {
  seed(IMAGE_SEED);
  const stamp = path.join(CD, 'sessions', SID, 'reactive.stamp');
  fs.rmSync(stamp, { force: true });
  const ok = dispatch('is this widget pipeline right?');
  eq(ok.status, 0, 'exit code (recall ran)');
  if (!fs.existsSync(stamp)) throw new Error('stamp missing after a prompt recall ran on');
  const builder = path.join(RD, 'build-index.js');
  fs.renameSync(builder, builder + '.off');
  try {
    for (const f of ['trigger-index.json', 'graph-index.json']) fs.rmSync(path.join(CD, f), { force: true });
    const dead = dispatch('is this widget pipeline right?');
    eq(dead.status, 0, 'exit code (dead index)');
    if (fs.existsSync(stamp)) throw new Error('stamp kept although the index could not be read');
  } finally {
    fs.renameSync(builder + '.off', builder);
  }
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
console.log(failed.length ? '\nFAILED: ' + failed.join(' | ') : '\nAll reactive tests passed');
process.exit(failed.length ? 1 : 0);
